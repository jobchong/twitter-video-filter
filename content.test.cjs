const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');
const source = readFileSync('content.js', 'utf8');
const hidden = 'twitter-video-filter-hidden';
const tweet = (media = '') => `<div data-testid="cellInnerDiv"><article data-testid="tweet"><a href="/person/status/123"><time>now</time></a>${media}</article></div>`;
function setup(t, html = tweet('<video></video>'), path = '/home', navigation = false) {
  const dom = new JSDOM(html, { url: `https://x.com${path}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const observers = [];
  const NativeObserver = w.MutationObserver;
  w.MutationObserver = class extends NativeObserver {
    constructor(callback) { super(callback); observers.push(this); }
  };
  t.after(() => { observers.forEach(observer => observer.disconnect()); dom.window.close(); });
  w.console.log = () => {};
  let clock = 0;
  let next = 0;
  const frames = new Map();
  w.requestAnimationFrame = cb => { frames.set(++next, cb); return next; };
  w.cancelAnimationFrame = id => frames.delete(id);
  Object.defineProperty(w.performance, 'now', { value: () => clock });
  const calls = [];
  w.scrollTo = ({top}) => { w.scrollY = top; calls.push(top); };
  if (navigation) {
    w.navigation = new w.EventTarget();
    w.navigation.currentEntry = { key: 'original-home' };
  }
  w.eval(source);
  return { w, calls, article: () => w.document.querySelector('article'), cell: () => w.document.querySelector('[data-testid="cellInnerDiv"]'),
    frame(ms = 16) { clock += ms; const pending = [...frames.values()]; frames.clear(); pending.forEach(cb => cb(clock)); },
    route(path, back = false) { w.history.pushState({}, '', path); w.dispatchEvent(new w.Event(back ? 'popstate' : 'hashchange')); },
    flush: () => new Promise(resolve => setImmediate(resolve)) };
}
test('home filters video but detail navigation clears markers and legacy display styles', t => {
  const env = setup(t);
  assert.ok(env.cell().classList.contains(hidden));
  assert.equal(env.w.getComputedStyle(env.cell()).height, '1px');
  env.cell().style.display = 'none';
  env.article().style.display = 'none';
  env.route('/person/status/123');
  assert.equal(env.w.document.documentElement.getAttribute('data-twitter-video-filter-route'), 'off');
  assert.equal(env.cell().classList.contains(hidden), false);
  assert.notEqual(env.w.getComputedStyle(env.cell()).visibility, 'hidden');
  assert.equal(env.cell().style.display, '');
  assert.equal(env.article().style.display, '');
  env.route('/home', true);
  assert.ok(env.cell().classList.contains(hidden));
});
test('detail pages also clean stale tweets inserted after route change', async t => {
  const env = setup(t, '', '/person/status/123');
  env.w.document.body.innerHTML = tweet('<video></video>');
  env.cell().classList.add(hidden);
  env.article().dataset.videoFiltered = 'true';
  env.cell().style.display = 'none';
  await env.flush();
  assert.equal(env.cell().classList.contains(hidden), false);
  assert.equal(env.cell().style.display, '');
});
test('removed video, recycled empty cell, and attribute-only video detection are reconciled', async t => {
  const env = setup(t);
  env.article().querySelector('video').remove();
  await env.flush();
  assert.equal(env.cell().classList.contains(hidden), false);
  const media = env.w.document.createElement('div');
  env.article().append(media);
  await env.flush();
  media.dataset.testid = 'videoPlayer';
  await env.flush();
  assert.ok(env.cell().classList.contains(hidden));
  env.article().remove();
  await env.flush();
  assert.equal(env.cell().classList.contains(hidden), false);
});
test('reply dialogs on home stay unfiltered', t => {
  const env = setup(t, `<div role="dialog">${tweet('<video></video>')}</div>`);
  assert.equal(env.cell().classList.contains(hidden), false);
});
test('Back restores the same tweet through delayed mount and layout shifts, then stops on input', t => {
  const env = setup(t, tweet());
  let absoluteTop = 520;
  const geometry = () => ({top: absoluteTop - env.w.scrollY, bottom: absoluteTop - env.w.scrollY + 200, height: 200});
  env.article().getBoundingClientRect = geometry;
  env.w.scrollY = 400;
  env.w.dispatchEvent(new env.w.Event('scroll'));
  env.route('/person/status/123');
  env.w.document.body.innerHTML = '';
  env.w.scrollY = 0;
  env.route('/home', true);
  assert.equal(env.w.scrollY, 400);
  env.w.document.body.innerHTML = tweet();
  env.article().getBoundingClientRect = geometry;
  absoluteTop = 650;
  env.frame();
  assert.equal(env.w.scrollY, 530);
  env.w.dispatchEvent(new env.w.Event('wheel'));
  absoluteTop = 900;
  env.frame();
  assert.equal(env.w.scrollY, 530);
});
test('restoration expires and ordinary Home navigation does not force saved scroll', t => {
  const env = setup(t, tweet());
  env.article().getBoundingClientRect = () => ({top: 200, bottom: 400, height: 200});
  env.w.scrollY = 300;
  env.w.dispatchEvent(new env.w.Event('scroll'));
  env.route('/person/status/123');
  env.w.document.body.innerHTML = '';
  env.w.scrollY = 0;
  env.route('/home');
  assert.equal(env.calls.length, 0);
  env.route('/person/status/123');
  env.route('/home', true);
  assert.equal(env.w.scrollY, 300);
  env.frame(2100);
  env.w.scrollY = 100;
  env.frame();
  assert.equal(env.w.scrollY, 100);
});
test('Navigation API restores only the saved history entry and leaving cancels pending frames', t => {
  const env = setup(t, tweet(), '/home', true);
  env.article().getBoundingClientRect = () => ({top: 120, bottom: 320, height: 200});
  env.w.scrollY = 400;
  env.w.navigation.dispatchEvent(new env.w.Event('navigate'));
  env.route('/person/status/123');
  env.w.document.body.innerHTML = '';
  env.w.scrollY = 0;
  env.w.navigation.currentEntry = {key: 'different-home'};
  env.route('/home', true);
  assert.equal(env.calls.length, 0);
  env.w.navigation.currentEntry = {key: 'original-home'};
  const event = new env.w.Event('currententrychange');
  event.navigationType = 'traverse';
  env.w.navigation.dispatchEvent(event);
  assert.equal(env.w.scrollY, 400);
  env.route('/person/status/456');
  env.w.scrollY = 0;
  env.frame();
  assert.equal(env.w.scrollY, 0);
});

// Structure observed in X's redesigned timeline (no data-testid attributes).
const modernTweet = (media = '') => `<ul><li data-index="0"><div role="article"><article role="none"><a id="post-time" href="/person/status/123">1h</a>${media}</article></div></li></ul>`;
test('redesigned timeline hides whole rows for quoted videos and unloaded video placeholders', async t => {
  const env = setup(t, modernTweet('<div class="embedded-tweet" role="link"><article><video></video></article></div>'));
  const row = env.w.document.querySelector('li');
  const post = env.w.document.querySelector('[role="article"]');
  assert.ok(row.classList.contains(hidden));
  assert.equal(env.w.getComputedStyle(row).height, '1px');
  assert.equal(post.dataset.videoFiltered, 'true');
  assert.equal(env.article().dataset.videoFiltered, undefined);
  env.article().querySelector('.embedded-tweet').remove();
  await env.flush();
  assert.equal(row.classList.contains(hidden), false);
  const placeholder = env.w.document.createElement('div');
  placeholder.setAttribute('role', 'group');
  post.append(placeholder);
  await env.flush();
  placeholder.setAttribute('aria-label', 'Video');
  await env.flush();
  assert.ok(row.classList.contains(hidden));
  env.route('/person/status/123');
  assert.equal(row.classList.contains(hidden), false);
  assert.equal(post.dataset.videoFiltered, undefined);
  env.route('/home', true);
  assert.ok(row.classList.contains(hidden));
  post.remove();
  await env.flush();
  assert.equal(row.classList.contains(hidden), false);
});
test('redesigned text/photo rows and videos in dialogs remain visible', t => {
  const env = setup(t, modernTweet('<img alt="Image">') + `<div role="dialog">${modernTweet('<video></video>')}</div>`);
  assert.equal(env.w.document.querySelectorAll(`.${hidden}`).length, 0);
});
test('redesigned timestamp links retain scroll restoration with quoted timestamps', t => {
  const env = setup(t, modernTweet('<article><a href="/quoted/status/456"><time>yesterday</time></a></article>'));
  const post = env.w.document.querySelector('[role="article"]');
  post.getBoundingClientRect = () => ({top: 120, bottom: 320, height: 200});
  env.w.scrollY = 400;
  env.w.dispatchEvent(new env.w.Event('scroll'));
  env.route('/person/status/123');
  env.w.document.body.innerHTML = modernTweet();
  env.w.scrollY = 0;
  env.w.document.querySelector('[role="article"]').getBoundingClientRect = () => ({top: 250, bottom: 450, height: 200});
  env.route('/home', true);
  assert.equal(env.w.scrollY, 130);
});
