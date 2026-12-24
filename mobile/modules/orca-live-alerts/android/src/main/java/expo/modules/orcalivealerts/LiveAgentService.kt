package expo.modules.orcalivealerts

import android.app.Notification
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log

/**
 * Foreground service of type connectedDevice: it keeps the app's network link to the paired
 * desktop open while agents run there, owns the live notification, and wakes JavaScript every 3 s
 * (React Native pauses JS timers when the screen is off). The module starts it only while at least
 * one agent is active; it is never sticky and holds no wake lock.
 */
class LiveAgentService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private var foreground = false
  /** The session reached a terminal rendering; onDestroy must leave it alone. */
  private var finished = false
  private var loggedPhase: String? = null
  /**
   * When the controller last drove this session. A foreground-service notification is exempt from
   * the platform's REASON_TIMEOUT cancellation, so the builder timeout cannot remove this card: the
   * service checks this deadline itself and ends the session when JavaScript goes quiet.
   *
   * Read from the same uptime clock as the tick that checks it: wall time keeps counting through
   * deep sleep, so a sleeping device would look like a dead controller on the first tick after wake.
   */
  @Volatile private var lastHeartbeatAt = 0L
  private val tick =
    object : Runnable {
      override fun run() {
        if (LiveAlertLifetime.serviceExpired(lastHeartbeatAt, nowUptime())) {
          Log.w(TAG, "fgs=stale heartbeat")
          finish(null)
          // The card is gone but JavaScript may come back believing it is still posted.
          LiveAlertBridge.emit(EVENT_EXPIRED)
          return
        }
        LiveAlertBridge.emit(EVENT_TICK)
        handler.postDelayed(this, TICK_MS)
      }
    }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    LiveAlertBridge.attachService(this)
    // Not ensureChannel: the module created this channel with the UI language's name and
    // description, and createNotificationChannel overwrites both. A waiting card can stay
    // unchanged for its whole life, so the service would never restore the translation.
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_SHOW -> {
        val payload = LiveAlertBridge.latestPayload
        if (payload != null) {
          show(payload)
        } else {
          // The session finished before this start arrived, so this start still owes
          // startForeground. Satisfy it with the card that finish left behind rather than a
          // placeholder: a placeholder post followed by finish(null) would delete that card.
          when (val decision = LiveAlertLifetime.startAfterFinish(LiveAlertBridge.finalPayload, foreground)) {
            LiveAlertLifetime.StartAfterFinish.Nothing -> Unit
            is LiveAlertLifetime.StartAfterFinish.Keep -> {
              val kept = decision.payload
              if (startInForeground(LiveAlertNotificationFactory.build(this, kept))) {
                finish(kept)
              }
            }
            LiveAlertLifetime.StartAfterFinish.Placeholder -> {
              if (startInForeground(placeholderNotification())) {
                finish(null)
              }
            }
          }
        }
      }
      ACTION_HIDE,
      ACTION_DISMISSED -> dismiss()
      else -> {
        if (!foreground) {
          stopSelf()
        }
      }
    }
    return START_NOT_STICKY
  }

  /** The controller is still driving this session; keeps [tick] from ending it as stale. */
  internal fun heartbeat() {
    lastHeartbeatAt = nowUptime()
  }

  /**
   * Posts or updates the notification; the first call moves the service to the foreground.
   * False means the card is posted without the service, so the caller must arm its retry.
   */
  internal fun show(payload: LiveAlertPayload): Boolean {
    heartbeat()
    val notification = LiveAlertNotificationFactory.build(this, payload)
    if (foreground) {
      notificationManager()?.notify(LiveAlertNotificationFactory.NOTIFICATION_ID, notification)
    } else if (!startInForeground(notification)) {
      return false
    }
    logPhase(payload, notification)
    return true
  }

  /** Ends the session: the notification becomes [finalPayload] when given, else it is removed. */
  internal fun finish(finalPayload: LiveAlertPayload?) {
    finished = true
    handler.removeCallbacks(tick)
    if (finalPayload != null) {
      stopForeground(STOP_FOREGROUND_DETACH)
      notificationManager()?.notify(
        LiveAlertNotificationFactory.NOTIFICATION_ID,
        LiveAlertNotificationFactory.build(this, finalPayload)
      )
    } else {
      stopForeground(STOP_FOREGROUND_REMOVE)
      notificationManager()?.cancel(LiveAlertNotificationFactory.NOTIFICATION_ID)
    }
    foreground = false
    loggedPhase = null
    Log.i(TAG, "fgs=stopped final=${finalPayload != null}")
    LiveAlertBridge.detachService(this)
    stopSelf()
  }

  // connectedDevice has no time limit today; if a later release adds one, stop within its grace.
  override fun onTimeout(startId: Int, fgsType: Int) {
    Log.w(TAG, "fgs=timeout type=$fgsType")
    finish(null)
  }

  /**
   * Swiping Orca from Recents: JavaScript state is gone, so the session cannot continue. Remove the
   * ongoing card rather than leave a "Working" nothing will update, and end the keep-alive.
   */
  override fun onTaskRemoved(rootIntent: Intent?) {
    Log.i(TAG, "task=removed")
    finish(null)
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    handler.removeCallbacks(tick)
    if (LiveAlertLifetime.cancelsOnDestroy(foreground, finished)) {
      // Destroyed without finish(): nothing updates this card again.
      stopForeground(STOP_FOREGROUND_REMOVE)
      notificationManager()?.cancel(LiveAlertNotificationFactory.NOTIFICATION_ID)
      Log.i(TAG, "fgs=destroyed-cancelled")
    }
    LiveAlertBridge.detachService(this)
    super.onDestroy()
  }

  private fun dismiss() {
    finish(null)
    LiveAlertBridge.emit(EVENT_DISMISSED)
  }

  private fun startInForeground(notification: Notification): Boolean {
    try {
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(
          LiveAlertNotificationFactory.NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        )
      } else {
        startForeground(LiveAlertNotificationFactory.NOTIFICATION_ID, notification)
      }
    } catch (e: RuntimeException) {
      // Background-start limits or a missing type prerequisite: keep the notification without the
      // service; the module tries the service again on a later update.
      Log.w(TAG, "fgs=start-failed error=${e.javaClass.simpleName}")
      notificationManager()?.notify(LiveAlertNotificationFactory.NOTIFICATION_ID, notification)
      stopSelf()
      return false
    }
    foreground = true
    lastHeartbeatAt = nowUptime()
    Log.i(TAG, "fgs=started type=connectedDevice sdk=${Build.VERSION.SDK_INT}")
    handler.removeCallbacks(tick)
    handler.postDelayed(tick, TICK_MS)
    return true
  }

  private fun placeholderNotification(): Notification =
    LiveAlertNotificationFactory.build(this, LiveAlertPayload.placeholder())

  // Lifecycle facts only. Titles and text can quote shell commands, so they are never logged.
  private fun logPhase(payload: LiveAlertPayload, notification: Notification) {
    if (payload.phase == loggedPhase) {
      return
    }
    loggedPhase = payload.phase
    val agents = payload.progressMax ?: 1
    if (Build.VERSION.SDK_INT >= 36) {
      val canPost = notificationManager()?.canPostPromotedNotifications()
      val promotable = notification.hasPromotableCharacteristics()
      Log.i(
        TAG,
        "phase=${payload.phase} agents=$agents canPostPromoted=$canPost promotable=$promotable"
      )
    } else {
      Log.i(TAG, "phase=${payload.phase} agents=$agents sdk=${Build.VERSION.SDK_INT}")
    }
  }

  private fun notificationManager(): NotificationManager? =
    getSystemService(NotificationManager::class.java)

  // Monotonic awake time, the clock Handler.postDelayed schedules on, so sleep cannot expire a card.
  private fun nowUptime(): Long = SystemClock.uptimeMillis()

  companion object {
    const val ACTION_SHOW = "expo.modules.orcalivealerts.SHOW"
    const val ACTION_HIDE = "expo.modules.orcalivealerts.HIDE"
    const val ACTION_DISMISSED = "expo.modules.orcalivealerts.DISMISSED"
    const val EVENT_TICK = "onTick"
    const val EVENT_DISMISSED = "onDismissed"
    /** The watchdog ended the session; the card is gone and the controller's cache is stale. */
    const val EVENT_EXPIRED = "onExpired"
    const val TAG = "OrcaLiveAlerts"
    private const val TICK_MS = 3_000L
  }
}
