const { withMainApplication } = require('expo/config-plugins')

const START_REACT = '    loadReactNative(this)'
const SOCKET_CONFIG = `    com.facebook.react.modules.websocket.WebSocketModule.setCustomClientBuilder { builder ->
      builder
        .callTimeout(15, java.util.concurrent.TimeUnit.SECONDS)
        .pingInterval(0, java.util.concurrent.TimeUnit.SECONDS)
        .minWebSocketMessageToCompress(Long.MAX_VALUE)
    }`

// OkHttp 4.9.2 can close a WebSocket deflater while it is writing, so skip outbound compression only.
// The app checks its sockets itself, so they don't take the pings of android-http-connections.js.
// React Native can't close a socket before it opens; callTimeout ends a stalled handshake and stops at HTTP 101.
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
