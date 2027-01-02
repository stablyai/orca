package expo.modules.orcamobilewebshell

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/** Boots the launch's page with the activity, about half a second before JavaScript could ask for it. */
class OrcaMobileWebShellPackage : Package {
  private companion object {
    var firstActivity = true
  }

  override fun createReactActivityLifecycleListeners(
    activityContext: Context
  ): List<ReactActivityLifecycleListener> = listOf(
    object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        // A secondary window is launched into an existing app: it neither shows the launch cover nor
        // consumes the main window's launch note, and its pages are prepared by its own runtime.
        if (activity.intent?.getBooleanExtra("orca.multiWindow.secondary", false) == true) {
          activity.window?.let(MobileWebShellKeyboardMotion::observe)
          return
        }
        if (Build.VERSION.SDK_INT == Build.VERSION_CODES.TIRAMISU) {
          // Android 13 can hand the app a null splash surface during a custom exit animation.
          activity.splashScreen.clearOnExitAnimationListener()
        }
        activity.window?.let(MobileWebShellKeyboardMotion::observe)
        val intent = activity.intent
        val fromIcon = intent?.action == Intent.ACTION_MAIN && intent.data == null && intent.extras == null
        val coldStart = firstActivity
        firstActivity = false
        val launch = MobileWebShellLaunchPage.take(activity, fromIcon)
        if (launch == null) {
          val ordinaryLaunch = intent?.data == null && (intent?.action == null || intent.action == Intent.ACTION_MAIN)
          if (coldStart && ordinaryLaunch && Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            // Expo blocks the first frame until JS is ready, which can outlast Android's input timeout.
            MobileWebShellLaunchCover.show(activity, withPicture = false, coldStart = true)
          }
          return
        }
        MobileWebShellSparePool.prepare(
          activity,
          launch.directory,
          launch.sessionId,
          "/",
          launch.init,
          covered = MobileWebShellLaunchCover.show(activity, launch.hasPicture)
        )
      }
    }
  )
}
