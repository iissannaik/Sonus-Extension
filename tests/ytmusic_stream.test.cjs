const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../sources/ytmusic-spotiflac/index.js'), 'utf8');

function runtime() {
  let extension;
  const context = vm.createContext({
    URL, URLSearchParams,
    registerExtension(value) { extension = value; },
    log: { info() {}, debug() {}, error() {}, warn() {} },
    utils: { sleep() {}, isDownloadCancelled: () => false },
    storage: { get() {}, set() {} },
    fetch() { throw new Error('Unexpected network request'); },
  });
  vm.runInContext(source, context);
  context.getYouTubePageInfo = () => ({ visitorData: 'visitor', playerUrl: '' });
  context.INNERTUBE_CLIENTS = [{ name: 'first' }, { name: 'second' }];
  return { context, extension };
}

const audio = (extra = {}) => ({
  url: 'https://media.example.test/audio?itag=251',
  extension: '.opus', mimeType: 'audio/webm; codecs="opus"', itag: 251,
  bitrate: 128000, clientName: 'first', availableAt: 0, ua: 'FixtureBrowser/1',
  alternatives: [], ...extra,
});

test('registers getStreamUrl while the manifest keeps host-known types', () => {
  const { extension } = runtime();
  assert.equal(typeof extension.getStreamUrl, 'function');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../sources/ytmusic-spotiflac/manifest.json')));
  const known = ['metadata_provider', 'download_provider', 'lyrics_provider'];
  assert.ok(manifest.type.every(type => known.includes(type)));
});

test('returns an InnerTube audio URL with the player headers', () => {
  const { context, extension } = runtime();
  context._tryInnerTubeClient = () => audio();
  const result = extension.getStreamUrl('video000001', 'best', {});
  assert.equal(result.success, true);
  assert.equal(result.url, 'https://media.example.test/audio?itag=251');
  assert.equal(result.format, 'opus');
  assert.equal(result.audio_codec, 'opus');
  assert.equal(result.headers['User-Agent'], 'FixtureBrowser/1');
  assert.equal(result.headers.Referer, 'https://music.youtube.com/watch?v=video000001');
  assert.equal(result.headers.Origin, 'https://www.youtube.com');
  assert.equal(result.wait_ms, 0);
});

test('skips a video container and uses its audio alternative', () => {
  const { context, extension } = runtime();
  context._tryInnerTubeClient = () => ({
    ...audio(),
    url: 'https://media.example.test/video', extension: '.m4a',
    mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
    alternatives: [audio({
      url: 'https://media.example.test/audio2', extension: '.m4a',
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    })],
  });
  const result = extension.getStreamUrl('video000001');
  assert.equal(result.url, 'https://media.example.test/audio2');
  assert.equal(result.audio_codec, 'aac');
});

test('reports the pre-roll wait before the media URL is usable', () => {
  const { context, extension } = runtime();
  context._tryInnerTubeClient = () => audio({ availableAt: Date.now() + 5000 });
  const result = extension.getStreamUrl('video000001');
  assert.ok(result.wait_ms > 4000 && result.wait_ms <= 5000, String(result.wait_ms));
});

test('accepts a YouTube link as the track ID', () => {
  const { context, extension } = runtime();
  context._tryInnerTubeClient = videoID => {
    assert.equal(videoID, 'abc123DEF_-');
    return audio();
  };
  assert.equal(extension.getStreamUrl('https://youtu.be/abc123DEF_-?si=x').success, true);
});

test('falls back to Cobalt when InnerTube offers nothing', () => {
  const { context, extension } = runtime();
  context._tryInnerTubeClient = () => ({ error: 'no usable audio URL' });
  context.requestCobaltAudioDownload = () => ({ url: 'https://cobalt.example.test/a', extension: '.opus' });
  const result = extension.getStreamUrl('video000001');
  assert.equal(result.url, 'https://cobalt.example.test/a');
  assert.equal(result.audio_codec, 'opus');
});

test('falls back to yt1d and reports a typed failure when everything fails', () => {
  const { context, extension } = runtime();
  context._tryInnerTubeClient = () => { throw new Error('client timeout'); };
  context.requestCobaltAudioDownload = () => { throw new Error('cobalt down'); };
  context.requestYt1dAudioDownload = () => ({ url: 'https://yt1d.example.test/a', extension: '.mp3' });
  const ok = extension.getStreamUrl('video000001');
  assert.equal(ok.url, 'https://yt1d.example.test/a');
  assert.equal(ok.audio_codec, 'mp3');

  context.requestYt1dAudioDownload = () => { throw new Error('yt1d down'); };
  const failed = extension.getStreamUrl('video000001');
  assert.equal(failed.success, false);
  assert.equal(failed.error_type, 'stream_error');
  assert.match(failed.error_message, /client timeout|cobalt down|yt1d down/);
});

test('rejects an invalid video ID without a request', () => {
  const { context, extension } = runtime();
  context.getYouTubePageInfo = () => assert.fail('an invalid ID must not be requested');
  for (const id of ['', 'short', '../track', 'https://example.test/watch?v=abc']) {
    const result = extension.getStreamUrl(id);
    assert.equal(result.success, false);
    assert.equal(result.error_type, 'invalid_input');
  }
});
