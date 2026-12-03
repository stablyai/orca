const fs = require('node:fs')
const path = require('node:path')
const { withDangerousMod } = require('expo/config-plugins')

// Why: expo-sharing names its share extension after its target, so the iOS share sheet would list
// "expo-sharing-extension". Name it after the app. List this plugin before expo-sharing: dangerous
// mods run last-registered first, and this one must run after the extension's Info.plist exists.
const EXTENSION_TARGET = 'expo-sharing-extension'
const DISPLAY_NAME = /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/

module.exports = function withIosShareExtensionDisplayName(config) {
  return withDangerousMod(config, [
    'ios',
    (modConfig) => {
      const plist = path.join(
        modConfig.modRequest.platformProjectRoot,
        EXTENSION_TARGET,
        'Info.plist'
      )
      const contents = fs.readFileSync(plist, 'utf8')
      if (!DISPLAY_NAME.test(contents)) {
        throw new Error(
          'ios-share-extension-display-name: the share extension Info.plist has no CFBundleDisplayName.'
        )
      }
      fs.writeFileSync(plist, contents.replace(DISPLAY_NAME, `$1${modConfig.name}$2`))
      return modConfig
    }
  ])
}
