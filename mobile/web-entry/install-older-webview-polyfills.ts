// Imported first by the entry: library modules call these built-ins while they evaluate.
import { installOlderWebViewPolyfills } from '../src/mobile-web-shell/bridge/page-lifecycle/older-webview-polyfills'
import { installWellFormedUriEncoders } from '../src/mobile-web-shell/bridge/page-lifecycle/well-formed-uri-encoders'

installOlderWebViewPolyfills()
installWellFormedUriEncoders()
