const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../sources/jiosaavn/index.js'), 'utf8');
const stream = 'https://aac.saavncdn.com/123/456_96.mp4?token=abc';
const track = (extra = {}) => ({
  id: 'track001', name: 'Signal', artists: 'Artist',
  external_urls: 'https://www.jiosaavn.com/song/signal/url-token',
  preview_url: stream, duration_ms: 200000, isrc: 'us-aaa-24-00001', ...extra,
});

function runtime() {
  let extension;
  const calls = { requests: [] };
  const store = new Map();
  const c = vm.createContext({
    registerExtension(value) { extension = value; },
    log: { info() {}, debug() {}, warn() {}, error() {} },
    storage: {
      get: key => store.get(key),
      set: (key, value) => store.set(key, value),
      remove: key => store.delete(key),
    },
    http: { get(url) { calls.requests.push(url); return { ok: false, statusCode: 404, body: '' }; } },
    file: { download: () => ({ success: false }) },
  });
  vm.runInContext(source, c);
  c.getSongService = () => track();
  return { c, extension, calls };
}

test('registers getStreamUrl while the manifest keeps host-known types', () => {
  const { extension } = runtime();
  assert.equal(typeof extension.getStreamUrl, 'function');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../sources/jiosaavn/manifest.json')));
  const known = ['metadata_provider', 'download_provider', 'lyrics_provider'];
  assert.ok(manifest.type.every(type => known.includes(type)));
});

test('streams the full CDN track at the highest bitrate by default', () => {
  const { extension } = runtime();
  const result = extension.getStreamUrl('track001');
  assert.equal(result.success, true);
  assert.equal(result.url, 'https://aac.saavncdn.com/123/456_320.mp4?token=abc');
  assert.equal(result.format, 'm4a');
  assert.equal(result.audio_codec, 'aac');
  assert.equal(result.duration_ms, 200000);
  assert.equal(result.isrc, 'USAAA2400001');
  assert.match(result.headers.Referer, /jiosaavn\.com/);
  assert.ok(result.headers['User-Agent']);
  assert.equal(result.track.id, 'track001');
});

test('honors an explicit quality and rejects an unknown one', () => {
  const { extension } = runtime();
  assert.match(extension.getStreamUrl('track001', 'AAC_96').url, /_96\.mp4/);
  const invalid = extension.getStreamUrl('track001', 'FLAC');
  assert.equal(invalid.success, false);
  assert.equal(invalid.error_type, 'quality_unavailable');
});

test('a prepared track streams without asking the service again', () => {
  const { c, extension, calls } = runtime();
  c.getSongService = () => assert.fail('a prepared track must not be looked up');
  const result = extension.getStreamUrl('track001', 'AAC_160', { preparedContext: { track: track() } });
  assert.equal(result.success, true);
  assert.match(result.url, /_160\.mp4/);
  assert.equal(calls.requests.length, 0);
});

test('reports a stream error when the service has no playable URL', () => {
  const { c, extension } = runtime();
  c.getSongService = () => track({ preview_url: '' });
  const result = extension.getStreamUrl('track001');
  assert.equal(result.success, false);
  assert.equal(result.error_type, 'stream_error');
});

test('rejects an invalid token before any request', () => {
  const { c, extension, calls } = runtime();
  c.getSongService = () => assert.fail('an invalid token must not be requested');
  const result = extension.getStreamUrl('../track');
  assert.equal(result.success, false);
  assert.equal(result.error_type, 'not_found');
  assert.equal(calls.requests.length, 0);
});
