// Imported first by the entry: library modules call these built-ins while they evaluate.
import 'core-js/actual/array/at'
import 'core-js/actual/string/at'
import 'core-js/actual/typed-array/at'
import 'core-js/actual/object/has-own'
import 'core-js/actual/array/find-last'
import 'core-js/actual/array/find-last-index'
import 'core-js/actual/structured-clone'
import 'core-js/actual/error/constructor'
import { installOlderWebViewPolyfills } from '../src/mobile-web-shell/bridge/page-lifecycle/older-webview-polyfills'
import { installWellFormedUriEncoders } from '../src/mobile-web-shell/bridge/page-lifecycle/well-formed-uri-encoders'

if (!AbortSignal.prototype.throwIfAborted) {
  Object.defineProperty(AbortSignal.prototype, 'throwIfAborted', {
    configurable: true,
    writable: true,
    value(this: AbortSignal) {
      if (this.aborted) {
        throw this.reason ?? new DOMException('Aborted', 'AbortError')
      }
    }
  })
}

if (globalThis.isSecureContext && globalThis.crypto && !crypto.randomUUID) {
  Object.defineProperty(crypto, 'randomUUID', {
    configurable: true,
    writable: true,
    value() {
      const bytes = crypto.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 15) | 64
      bytes[8] = (bytes[8] & 63) | 128
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
      return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20)
      ].join('-')
    }
  })
}

installOlderWebViewPolyfills()
installWellFormedUriEncoders()
