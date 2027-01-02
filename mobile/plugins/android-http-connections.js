const { withMainApplication } = require('expo/config-plugins')

const START_REACT = '    loadReactNative(this)'
const HTTP_CONFIG = `    val httpCache = okhttp3.Cache(java.io.File(cacheDir, "http-cache"), 10L * 1024 * 1024)
    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory {
      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder()
        .cache(httpCache)
        .pingInterval(10, java.util.concurrent.TimeUnit.SECONDS)
        .build()
    }`

// React Native sets no timeouts, so OkHttp keeps sending requests into an HTTP/2 connection that died without closing.
// An unanswered ping closes it. The cache is React Native's own, shared because two can't use one folder.
module.exports = function withAndroidHttpConnections(config) {
  return withMainApplication(config, (cfg) => {
    const { contents, language } = cfg.modResults
    if (language !== 'kt' || !contents.includes(START_REACT)) {
      throw new Error(
        'android-http-connections: expected loadReactNative in the Kotlin MainApplication'
      )
    }
    if (!contents.includes(HTTP_CONFIG)) {
      cfg.modResults.contents = contents.replace(START_REACT, `${HTTP_CONFIG}\n${START_REACT}`)
    }
    return cfg
  })
}
