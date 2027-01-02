const { withMainActivity } = require('expo/config-plugins')

// Search from a chat opens a native Home field. Its hardware keys never reach the WebView.
const CLASS_HEADER = 'class MainActivity : ReactActivity() {'
const SEARCH_KEYS = `
  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    val search = currentFocus?.getTag(com.facebook.react.R.id.view_tag_native_id) == "orca-global-search"
    if (search && event.action == android.view.KeyEvent.ACTION_DOWN &&
        ((event.keyCode == android.view.KeyEvent.KEYCODE_K && event.hasModifiers(android.view.KeyEvent.META_CTRL_ON)) ||
         (event.keyCode == android.view.KeyEvent.KEYCODE_ESCAPE && event.hasNoModifiers()))) {
      if (event.repeatCount == 0) onBackPressedDispatcher.onBackPressed()
      return true
    }
    return super.dispatchKeyEvent(event)
  }
`

module.exports = function withAndroidSearchShortcuts(config) {
  return withMainActivity(config, (cfg) => {
    const { language, contents } = cfg.modResults
    if (contents.includes(SEARCH_KEYS)) {
      return cfg
    }
    if (
      language !== 'kt' ||
      contents.split(CLASS_HEADER).length !== 2 ||
      contents.includes('fun dispatchKeyEvent(')
    ) {
      throw new Error(
        'android-search-shortcuts: check the MainActivity template before installing the search key handler.'
      )
    }
    cfg.modResults.contents = contents.replace(CLASS_HEADER, CLASS_HEADER + SEARCH_KEYS)
    return cfg
  })
}
