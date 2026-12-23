package expo.modules.orcalivealerts

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Bundle

/**
 * Builds the live agent notification. A Live Update (Android 16, API 36) must: use a standard,
 * BigText, Call, Progress or Metric style; request promotion; be ongoing; have a content title;
 * have no custom RemoteViews; not be a group summary; not be colorized; and sit on a channel that
 * is not IMPORTANCE_MIN. Older Android gets the same notification without the promotion calls.
 *
 * Nothing here uses a native chronometer: ColorOS 17 strips a promoted card's body copy down to
 * title, clock and subtext when one is set, so the elapsed time is formatted text (elapsedText).
 */
internal object LiveAlertNotificationFactory {
  const val CHANNEL_ID = "orca-live-activity"
  const val NOTIFICATION_ID = 7301
  const val EXTRA_TARGET = "expo.modules.orcalivealerts.TARGET"
  private const val REQUEST_OPEN = 7301
  private const val REQUEST_HIDE = 7302
  private const val REQUEST_DELETE = 7303
  private const val CHANNEL_NAME = "Live agent activity"
  private const val CHANNEL_DESCRIPTION = "Ongoing status while coding agents run on your desktop"
  // Notification.EXTRA_REQUEST_PROMOTED_ONGOING; the literal avoids depending on SDK stubs.
  private const val EXTRA_REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"
  private val ACCENT_COLOR = 0xFF6366F1.toInt()
  private val PENDING_FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

  /**
   * Android 16 shipped two promotion contracts. The original release's
   * Notification.hasPromotableCharacteristics requires EXTRA_COLORIZED on a non-call notification,
   * while the published guidance says a promoted card must NOT be colorized. An SDK_INT check
   * cannot tell them apart, so the platform is asked directly once per process and the answer is
   * reused: whatever the build in front of us accepts is what we post.
   */
  @Volatile private var colorizeForPromotion: Boolean? = null

  /** Silent and badge-free. IMPORTANCE_DEFAULT because Live Updates refuse IMPORTANCE_MIN. */
  fun ensureChannel(context: Context, name: String = CHANNEL_NAME, description: String = CHANNEL_DESCRIPTION) {
    if (Build.VERSION.SDK_INT < 26) {
      return
    }
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val channel = NotificationChannel(CHANNEL_ID, name, NotificationManager.IMPORTANCE_DEFAULT)
    channel.description = description
    channel.setSound(null, null)
    channel.enableVibration(false)
    channel.setShowBadge(false)
    manager.createNotificationChannel(channel)
  }

  fun build(context: Context, payload: LiveAlertPayload): Notification {
    val builder = newBuilder(context)
    // setColor is an accent only; setColorized is decided per build in applyOngoing.
    builder
      .setSmallIcon(smallIcon(context))
      .setContentTitle(payload.title)
      .setContentText(payload.text)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setColor(ACCENT_COLOR)
      .setWhen(payload.startedAt)
      .setShowWhen(true)
      .setContentIntent(openIntent(context, payload.targetJson))
    val subText = payload.subText
    if (subText != null) {
      builder.setSubText(subText)
    }
    applyStyle(context, builder, payload)
    // Re-armed on every post and update, so a session that stops updating clears itself.
    val timeout = LiveAlertLifetime.timeoutFor(payload.isOngoing)
    if (timeout != null && Build.VERSION.SDK_INT >= 26) {
      builder.setTimeoutAfter(timeout)
    }
    if (payload.isOngoing) {
      applyOngoing(context, builder, payload)
    } else {
      builder.setAutoCancel(true)
    }
    return builder.build()
  }

  private fun newBuilder(context: Context): Notification.Builder =
    if (Build.VERSION.SDK_INT >= 26) {
      Notification.Builder(context, CHANNEL_ID)
    } else {
      legacyBuilder(context)
    }

  @Suppress("DEPRECATION")
  private fun legacyBuilder(context: Context): Notification.Builder =
    Notification.Builder(context).setPriority(Notification.PRIORITY_DEFAULT)

  // API 36+: a ProgressStyle bar (one segment per session agent) once a session has 2+ agents,
  // else BigText. Older Android: BigText plus the classic progress bar.
  private fun applyStyle(context: Context, builder: Notification.Builder, payload: LiveAlertPayload) {
    val total = payload.progressMax
    val finished = payload.progress ?: 0
    if (Build.VERSION.SDK_INT >= 36 && total != null && total >= 2) {
      // Never indeterminate on a ProgressStyle: it hides the tracker and reads as a stalled card.
      val segment =
        Notification.ProgressStyle.Segment(total).setColor(segmentColor(context))
      val style =
        Notification.ProgressStyle()
          .setProgressSegments(listOf(segment))
          .setProgress(finished.coerceIn(0, total))
      builder.setStyle(style)
      return
    }
    builder.setStyle(Notification.BigTextStyle().bigText(payload.text))
    if (Build.VERSION.SDK_INT < 36) {
      if (total != null && total >= 2) {
        builder.setProgress(total, finished.coerceIn(0, total), false)
      } else if (payload.indeterminate) {
        builder.setProgress(0, 0, true)
      }
    }
  }

  /**
   * Whether this build's promotion check demands a colorized notification. Probed once with a
   * throwaway notification built the same way as the real one, then cached for the process.
   */
  private fun promotionNeedsColorization(context: Context): Boolean {
    colorizeForPromotion?.let { return it }
    val answer = probeColorization(context)
    colorizeForPromotion = answer
    return answer
  }

  private fun probeColorization(context: Context): Boolean {
    // A notification that is promotable in every other respect: ongoing, titled, no custom views.
    fun probe(colorized: Boolean): Boolean {
      val builder =
        newBuilder(context)
          .setSmallIcon(smallIcon(context))
          .setContentTitle("probe")
          .setOngoing(true)
          .setStyle(Notification.BigTextStyle().bigText("probe"))
          .setColorized(colorized)
      return builder.build().hasPromotableCharacteristics()
    }
    return try {
      !probe(false) && probe(true)
    } catch (e: RuntimeException) {
      // An unknown framework: post uncolorized, as the published guidance says.
      false
    }
  }

  // ColorOS 17 greys a segment that does not clear 3:1 against the shade, so measure and fall back.
  private fun segmentColor(context: Context): Int {
    val night = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    return LiveAlertContrast.segmentColor(night == Configuration.UI_MODE_NIGHT_YES)
  }

  private fun applyOngoing(context: Context, builder: Notification.Builder, payload: LiveAlertPayload) {
    // A swipe (Android 14+ lets users dismiss ongoing notifications) or Hide ends the session.
    builder
      .setOngoing(true)
      .setDeleteIntent(serviceIntent(context, LiveAgentService.ACTION_DISMISSED, REQUEST_DELETE))
      .addAction(hideAction(context, payload.hideLabel))
    if (Build.VERSION.SDK_INT >= 31) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    if (Build.VERSION.SDK_INT >= 36) {
      // Request promotion. The android-36 SDK has no Notification.Builder.setRequestPromotedOngoing;
      // the extra is what that setter (and NotificationCompat's) writes and what the system reads.
      builder.addExtras(Bundle().apply { putBoolean(EXTRA_REQUEST_PROMOTED_ONGOING, true) })
      // The status-bar chip; payloads keep it to 7 characters or fewer so it shows whole.
      val chip = payload.chipText
      if (chip != null) {
        builder.setShortCriticalText(chip)
      }
      // Only the builds whose promotion check demands it; setColorized(true) disqualifies the rest.
      if (promotionNeedsColorization(context)) {
        builder.setColorized(true)
      }
    }
  }

  // A monochrome vector, not the launcher icon: notification_icon.png is pure black on
  // transparent, and ColorOS 17 renders it as an invisible black glyph on its dark card.
  private fun hideAction(context: Context, label: String?): Notification.Action =
    Notification.Action.Builder(
      Icon.createWithResource(context, R.drawable.orca_live_alerts_hide),
      // Localized by TypeScript with the rest of the card's copy; English when absent.
      label ?: "Hide",
      serviceIntent(context, LiveAgentService.ACTION_HIDE, REQUEST_HIDE)
    ).build()

  private fun serviceIntent(context: Context, action: String, requestCode: Int): PendingIntent {
    val intent = Intent(context, LiveAgentService::class.java).setAction(action)
    return PendingIntent.getService(context, requestCode, intent, PENDING_FLAGS)
  }

  // The launch intent plus the tap target as an extra: the module hands it to JavaScript through
  // OnNewIntent (warm) or consumeLaunchTarget (cold). A URL would hit expo-router's unmatched route.
  private fun openIntent(context: Context, targetJson: String?): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (targetJson != null) {
      launch.putExtra(EXTRA_TARGET, targetJson)
    }
    return PendingIntent.getActivity(context, REQUEST_OPEN, launch, PENDING_FLAGS)
  }

  // expo-notifications generates drawable/notification_icon from app.config.js; fall back to the
  // app icon so a build without it still posts.
  private fun smallIcon(context: Context): Int {
    val id = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    return if (id != 0) id else context.applicationInfo.icon
  }
}
