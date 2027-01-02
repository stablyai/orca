const fs = require('node:fs')
const path = require('node:path')
const { withAndroidManifest, withDangerousMod, AndroidConfig } = require('expo/config-plugins')

// allowBackup="false" stops cloud backup but not Android 12+ device-to-device transfer, which copies filesDir.
// Page builds are re-downloadable and the usage widget's snapshot belongs to this phone's pairings, so a new
// phone starts without them.
module.exports = function withAndroidDeviceTransferRules(config) {
  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      const folder = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res/xml')
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(
        path.join(folder, 'data_extraction_rules.xml'),
        [
          '<?xml version="1.0" encoding="utf-8"?>',
          '<data-extraction-rules>',
          '  <device-transfer>',
          '    <exclude domain="file" path="mobile-web/"/>',
          '    <exclude domain="sharedpref" path="orca_usage_widget.xml"/>',
          // What the last launch showed, which names chats and computers.
          '    <exclude domain="file" path="orca-launch-page.json"/>',
          '    <exclude domain="file" path="orca-launch-page.json.next"/>',
          '    <exclude domain="file" path="orca-launch-picture.jpg"/>',
          '    <exclude domain="file" path="orca-launch-picture.jpg.next"/>',
          '  </device-transfer>',
          '</data-extraction-rules>',
          ''
        ].join('\n')
      )
      return cfg
    }
  ])
  return withAndroidManifest(config, (cfg) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults)
    application.$['android:dataExtractionRules'] = '@xml/data_extraction_rules'
    return cfg
  })
}
