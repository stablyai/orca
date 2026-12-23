package expo.modules.orcalivealerts

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Debug-only ADB entry points, so every phase and fallback can be forced without a desktop:
 *
 *   adb shell am broadcast -a expo.modules.orcalivealerts.DEBUG_SHOW \
 *     --es payload '{"phase":"working","title":"Agent working","text":"Running npm test"}'
 *   adb shell am broadcast -a expo.modules.orcalivealerts.DEBUG_SHOW \
 *     --es payload '{"phase":"working","title":"Working","text":"npm test","progress":2,"progressMax":5}'
 *   adb shell am broadcast -a expo.modules.orcalivealerts.DEBUG_FINISH --es payload '{"phase":"final",...}'
 *   adb shell am broadcast -a expo.modules.orcalivealerts.DEBUG_SWEEP
 *
 * `progress` is finished agents, `progressMax` the session total; both are null for a single agent.
 *
 * This file lives under src/debug, which Gradle merges into debug builds only. The receiver is
 * exported so `adb shell am broadcast` can reach it; its DUMP permission keeps other apps out.
 */
class LiveAlertDebugReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      ACTION_SHOW -> show(context, intent)
      ACTION_FINISH -> finish(context, intent)
      ACTION_SWEEP -> sweep(context)
      else -> return
    }
  }

  private fun show(context: Context, intent: Intent) {
    val payload = LiveAlertPayload.parse(intent.getStringExtra(EXTRA_PAYLOAD))
    if (payload == null) {
      Log.w(LiveAgentService.TAG, "debug=bad-payload")
      return
    }
    LiveAlertNotificationFactory.ensureChannel(context)
    LiveAlertBridge.latestPayload = payload
    // Always the notification-only path: a debug post must not depend on a service start.
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    manager.notify(
      LiveAlertNotificationFactory.NOTIFICATION_ID,
      LiveAlertNotificationFactory.build(context, payload)
    )
    Log.i(LiveAgentService.TAG, "debug=show phase=${payload.phase}")
  }

  private fun finish(context: Context, intent: Intent) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val payload = LiveAlertPayload.parse(intent.getStringExtra(EXTRA_PAYLOAD))
    LiveAlertBridge.latestPayload = null
    if (payload != null) {
      manager.notify(
        LiveAlertNotificationFactory.NOTIFICATION_ID,
        LiveAlertNotificationFactory.build(context, payload)
      )
      Log.i(LiveAgentService.TAG, "debug=finish phase=${payload.phase}")
    } else {
      manager.cancel(LiveAlertNotificationFactory.NOTIFICATION_ID)
      Log.i(LiveAgentService.TAG, "debug=finish cancelled")
    }
  }

  /** Forces the app-start sweep, which normally only runs from the module's OnCreate. */
  private fun sweep(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val active =
      manager.activeNotifications.any {
        it.id == LiveAlertNotificationFactory.NOTIFICATION_ID && it.isOngoing
      }
    val owned = LiveAlertBridge.service != null || LiveAlertBridge.latestPayload != null
    if (LiveAlertLifetime.sweepsOnStartup(owned, active)) {
      manager.cancel(LiveAlertNotificationFactory.NOTIFICATION_ID)
      Log.i(LiveAgentService.TAG, "debug=sweep-cancelled")
    } else {
      Log.i(LiveAgentService.TAG, "debug=sweep-kept owned=$owned ongoing=$active")
    }
  }

  private companion object {
    const val ACTION_SHOW = "expo.modules.orcalivealerts.DEBUG_SHOW"
    const val ACTION_FINISH = "expo.modules.orcalivealerts.DEBUG_FINISH"
    const val ACTION_SWEEP = "expo.modules.orcalivealerts.DEBUG_SWEEP"
    const val EXTRA_PAYLOAD = "payload"
  }
}
