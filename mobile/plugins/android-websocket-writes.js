const { withMainApplication } = require('expo/config-plugins')

const START_REACT = '    loadReactNative(this)'
const SOCKET_CONFIG = `    val webSocketDispatcher = okhttp3.Dispatcher().apply {
      maxRequests = 64
      maxRequestsPerHost = 32
    }
    com.facebook.react.modules.websocket.WebSocketModule.setCustomClientBuilder { builder ->
      builder
        .dispatcher(webSocketDispatcher)
        .callTimeout(15, java.util.concurrent.TimeUnit.SECONDS)
        .minWebSocketMessageToCompress(Long.MAX_VALUE)
    }`

// OkHttp 4.9.2 can close a deflater mid-write, and React Native discards pre-open RealWebSockets so
// JS close() is a no-op while readTimeout(0) hangs TLS/HTTP-101 upgrades indefinitely. Bound only the
// handshake via callTimeout (disarmed on HTTP 101 via call.timeoutEarlyExit()) on an isolated Dispatcher.
module.exports = function withAndroidWebSocketWrites(config) {
  return withMainApplication(config, (cfg) => {
    const { contents, language } = cfg.modResults
    if (language !== 'kt' || !contents.includes(START_REACT)) {
      throw new Error(
        'android-websocket-writes: expected loadReactNative in the Kotlin MainApplication'
      )
    }
    if (!contents.includes(SOCKET_CONFIG)) {
      cfg.modResults.contents = contents.replace(START_REACT, `${SOCKET_CONFIG}\n${START_REACT}`)
    }
    return cfg
  })
}
