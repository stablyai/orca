package expo.modules.orcausagewidget

import android.app.Activity
import android.content.Context
import android.content.Intent
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class OrcaUsageWidgetPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(
      object : ReactActivityLifecycleListener {
        // Android reopens an evicted app on its old intent and sends the tap before React can hear it; getInitialURL reads this one.
        override fun onNewIntent(intent: Intent?): Boolean {
          if (intent?.dataString?.startsWith(USAGE_LINK) == true) (activityContext as? Activity)?.intent = intent
          return false
        }
      }
    )
}
