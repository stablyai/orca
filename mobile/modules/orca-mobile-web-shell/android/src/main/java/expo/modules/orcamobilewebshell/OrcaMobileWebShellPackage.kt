package expo.modules.orcamobilewebshell

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/** Boots the launch's page with the activity, about half a second before JavaScript could ask for it. */
class OrcaMobileWebShellPackage : Package {
  override fun createReactActivityLifecycleListeners(
    activityContext: Context
  ): List<ReactActivityLifecycleListener> = listOf(
    object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        val intent = activity.intent
        val fromIcon = intent?.action == Intent.ACTION_MAIN && intent.data == null && intent.extras == null
        val launch = MobileWebShellLaunchPage.take(activity, fromIcon) ?: return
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
