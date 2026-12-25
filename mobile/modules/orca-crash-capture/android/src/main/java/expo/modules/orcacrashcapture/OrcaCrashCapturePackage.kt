package expo.modules.orcacrashcapture

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/** Installed with the application, so a crash before React Native starts is saved too. */
class OrcaCrashCapturePackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(
      object : ApplicationLifecycleListener {
        override fun onCreate(application: Application) {
          NativeCrashLog.install(application)
        }
      }
    )
}
