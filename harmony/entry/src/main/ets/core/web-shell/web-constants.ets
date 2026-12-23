export const MOBILE_WEB_SCHEME = 'orca-mobile-web';
export const MOBILE_WEB_BRIDGE_OBJECT = 'orcaBridge';
export const MOBILE_WEB_NATIVE_OBJECT = '__orcaNative';
export const MOBILE_WEB_PORT_MESSAGE = '__orca_port__';
export const MOBILE_WEB_MAX_URL_LENGTH = 8 * 1024;

export const MOBILE_WEB_SHELL_CSP: string = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  'media-src blob:',
  "object-src 'none'",
  "frame-src 'self'",
  "child-src 'none'",
  "worker-src 'none'",
  'base-uri about:',
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ');

export const MOBILE_WEB_BOOTSTRAP_SCRIPT: string = `
(function(){
  'use strict';
  var deny = function(){ throw new TypeError('Network access is disabled'); };
  try { Object.defineProperty(globalThis, 'WebSocket', { value: deny, configurable: false, writable: false }); } catch (e) {}
  try { Object.defineProperty(globalThis, 'RTCPeerConnection', { value: deny, configurable: false, writable: false }); } catch (e) {}
  try { Object.defineProperty(globalThis, 'webkitRTCPeerConnection', { value: deny, configurable: false, writable: false }); } catch (e) {}
  try { Object.defineProperty(globalThis, 'mozRTCPeerConnection', { value: deny, configurable: false, writable: false }); } catch (e) {}
  try { Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: function(){ return undefined; }, configurable: false }); } catch (e) {}
  try { Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: false, writable: false }); } catch (e) {}
  try { Object.defineProperty(globalThis, 'open', { value: function(){ return null; }, configurable: false, writable: false }); } catch (e) {}
  var port = null;
  var pending = [];
  var handler = null;
  function deliver(json) {
    if (typeof handler === 'function') {
      try { handler({ data: json }); } catch (e) {}
    }
  }
  function flushPending() {
    if (!port) { return; }
    for (var index = 0; index < pending.length; index++) {
      try { port.postMessage(pending[index]); } catch (e) {}
    }
    pending.length = 0;
  }
  window.addEventListener('message', function(event) {
    if (event && event.data === '__orca_port__' && event.ports && event.ports[0]) {
      if (port) { try { port.close(); } catch (e) {} }
      port = event.ports[0];
      port.onmessage = function(ev) { deliver(ev.data); };
      flushPending();
    }
  });
  var bridge = {};
  Object.defineProperty(bridge, 'postMessage', {
    value: function(json) {
      if (typeof json !== 'string') { throw new TypeError('orcaBridge.postMessage expects a string'); }
      if (port) { port.postMessage(json); } else { pending.push(json); }
    },
    configurable: false,
    writable: false,
    enumerable: true
  });
  Object.defineProperty(bridge, 'onmessage', {
    get: function() { return handler; },
    set: function(value) { handler = typeof value === 'function' ? value : null; },
    configurable: false,
    enumerable: true
  });
  Object.defineProperty(globalThis, 'orcaBridge', {
    value: bridge,
    configurable: false,
    writable: false,
    enumerable: true
  });
  function askPort() {
    try {
      if (globalThis.__orcaNative && typeof globalThis.__orcaNative.requestPort === 'function') {
        globalThis.__orcaNative.requestPort();
      }
    } catch (e) {
      console.error('orca bridge requestPort failed: ' + (e && e.message));
    }
  }
  askPort();
  var attempts = 0;
  var timer = setInterval(function() {
    if (port || attempts >= 30) { clearInterval(timer); return; }
    attempts += 1;
    askPort();
  }, 100);
})();
`;
