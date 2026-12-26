const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withMainActivity,
  withMainApplication
} = require('expo/config-plugins')

// Keep the paired app and its read-only screen in independent tasks and React lifecycles.
module.exports = function withRearDisplay(config) {
  config = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults)
    app.service ??= []
    if (!app.service.some((service) => service.$['android:name'] === '.RearReturnService')) {
      app.service.push({
        $: { 'android:name': '.RearReturnService', 'android:exported': 'false' }
      })
    }
    app.provider ??= []
    if (
      !app.provider.some(
        (provider) => provider.$['android:name'] === 'rikka.shizuku.ShizukuProvider'
      )
    ) {
      app.provider.push({
        $: {
          'android:name': 'rikka.shizuku.ShizukuProvider',
          'android:authorities': config.android.package + '.shizuku',
          'android:enabled': 'true',
          'android:exported': 'true',
          'android:multiprocess': 'false',
          'android:permission': 'android.permission.INTERACT_ACROSS_USERS_FULL'
        }
      })
    }
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults)
    if (!app.activity.some((activity) => activity.$['android:name'] === '.RearActivity')) {
      app.activity.push({
        $: {
          'android:name': '.RearActivity',
          'android:label': 'Orca Board',
          'android:process': ':rear',
          'android:taskAffinity': config.android.package + '.board',
          'android:configChanges': main.$['android:configChanges'],
          'android:theme': main.$['android:theme'],
          'android:launchMode': 'singleInstance',
          'android:excludeFromRecents': 'true',
          'android:hardwareAccelerated': 'true',
          'android:turnScreenOn': 'true',
          'android:resizeableActivity': 'true',
          'android:permission': 'android.permission.DUMP',
          'android:exported': 'true'
        },
        'meta-data': [{ $: { 'android:name': 'miui.rear.policy', 'android:value': 'miui' } }]
      })
      app.activity.push({
        $: {
          'android:name': '.RearLauncher',
          'android:label': 'Orca Board',
          'android:taskAffinity': config.android.package + '.launch',
          'android:theme': '@android:style/Theme.Translucent.NoTitleBar',
          'android:excludeFromRecents': 'true',
          'android:exported': 'true'
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
            category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }]
          }
        ]
      })
    }
    return mod
  })
  config = withAppBuildGradle(config, (mod) => {
    const file = mod.modResults
    if (file.language !== 'groovy') {
      throw new Error('Unexpected Expo Android Gradle template')
    }
    if (!file.contents.includes('dev.rikka.shizuku:api:')) {
      file.contents += `

android {
    buildFeatures { aidl true }
    sourceSets.main {
        java.srcDir "../../plugins/rear-display/src"
        aidl.srcDir "../../plugins/rear-display/aidl"
    }
    sourceSets.test.java.srcDir "../../plugins/rear-display/test"
}
dependencies {
    implementation "dev.rikka.shizuku:api:13.1.5"
    implementation "dev.rikka.shizuku:provider:13.1.5"
    testImplementation "junit:junit:4.13.2"
}
`
    }
    return mod
  })
  config = withMainApplication(config, (mod) => {
    const src = mod.modResults.contents
    const base = 'class MainApplication : Application(),'
    const rear = 'class MainApplication : RearApplication(),'
    if (!src.includes(rear) && !src.includes(base)) {
      throw new Error('Unexpected Expo Android application template')
    }
    mod.modResults.contents = src.replace(base, rear)
    return mod
  })
  return withMainActivity(config, (mod) => {
    const src = mod.modResults.contents
    if (src.includes('open class MainActivity : ReactActivity()')) {
      return mod
    }
    if (!src.includes('class MainActivity : ReactActivity()')) {
      throw new Error('Unexpected Expo Android main activity template')
    }
    mod.modResults.contents = src.replace('class MainActivity :', 'open class MainActivity :')
    return mod
  })
}
