const { AndroidConfig, withAndroidManifest, withMainApplication } = require('expo/config-plugins')

const SERVICE =
  'com.google.android.datatransport.runtime.scheduling.jobscheduling.JobInfoSchedulerService'
const PROCESS = ':orca_transport'

// JobService callbacks have a deadline on their process's main thread, even during a slow UI resume.
module.exports = function withAndroidTransportJob(config) {
  config = withAndroidManifest(config, (cfg) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults)
    const services = (application.service ??= [])
    const existing = services.find((service) => service.$['android:name'] === SERVICE)
    if (existing) {
      existing.$['android:process'] = PROCESS
    } else {
      services.push({ $: { 'android:name': SERVICE, 'android:process': PROCESS } })
    }
    return cfg
  })

  return withMainApplication(config, (cfg) => {
    const { contents, language } = cfg.modResults
    const onCreate = '  override fun onCreate() {'
    const callbacks = ['    super.onCreate()', '    super.onConfigurationChanged(newConfig)']
    if (language !== 'kt' || ![onCreate, ...callbacks].every((line) => contents.includes(line))) {
      throw new Error(
        'android-transport-job: expected the Kotlin MainApplication lifecycle methods'
      )
    }
    const processCheck = `  private val isTransportProcess by lazy {
    val processName = if (android.os.Build.VERSION.SDK_INT >= 28) {
      Application.getProcessName()
    } else {
      getSystemService(android.app.ActivityManager::class.java)?.runningAppProcesses
        ?.firstOrNull { it.pid == android.os.Process.myPid() }?.processName
    }
    processName == "$packageName${PROCESS}"
  }`
    if (!contents.includes(processCheck)) {
      cfg.modResults.contents = contents.replace(onCreate, `${processCheck}\n\n${onCreate}`)
    }
    for (const call of callbacks) {
      const guarded = `${call}\n    if (isTransportProcess) return`
      if (!cfg.modResults.contents.includes(guarded)) {
        cfg.modResults.contents = cfg.modResults.contents.replace(call, guarded)
      }
    }
    return cfg
  })
}
