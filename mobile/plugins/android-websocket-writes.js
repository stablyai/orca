const { withMainApplication } = require('expo/config-plugins')

const START_REACT = '    loadReactNative(this)'
const SOCKET_CONFIG = `    com.facebook.react.modules.websocket.WebSocketModule.setCustomClientBuilder { builder ->
      builder.minWebSocketMessageToCompress(Long.MAX_VALUE)
    }`

// OkHttp 4.9.2 can close a WebSocket deflater while it is writing. Skip outbound compression only.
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
