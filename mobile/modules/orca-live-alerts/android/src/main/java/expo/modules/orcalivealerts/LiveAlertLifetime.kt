package expo.modules.orcalivealerts

/**
 * When the notification may outlive its session. Pure so the decisions are testable on the JVM:
 * the service and the module only supply the facts.
 */
internal object LiveAlertLifetime {
  /**
   * Ongoing posts carry this timeout; every update re-arms it, so a dead session clears in ~2 min.
   * Notification-only posts rely on it: no service owns them.
   */
  const val ONGOING_STALE_MS = 120_000L

  /** The detached final card keeps its own, longer timeout so a result can be read. */
  const val FINAL_TIMEOUT_MS = 600_000L

  /**
   * How long the service waits for a controller heartbeat before ending a session. Wider than one
   * tick (3 s) by a lot, so a slow poll never trips it, and about as long as a dead card may live.
   */
  const val SERVICE_STALE_MS = ONGOING_STALE_MS

  /** Null means no timeout: a build without the API keeps the notification until it is cancelled. */
  fun timeoutFor(isOngoing: Boolean): Long? = if (isOngoing) ONGOING_STALE_MS else FINAL_TIMEOUT_MS

  /**
   * A destroyed service removes its ongoing notification: nothing will update it again, and a
   * stale "Working" is worse than none. A finished session keeps whatever it left behind.
   */
  fun cancelsOnDestroy(foreground: Boolean, finished: Boolean): Boolean = foreground && !finished

  /**
   * The app start sweep: a notification left by a killed process is stale only when no session owns
   * it. A final card is left to its own timeout.
   */
  fun sweepsOnStartup(owned: Boolean, notificationOngoing: Boolean): Boolean =
    !owned && notificationOngoing

  /**
   * What a queued ACTION_SHOW must do when it arrives after the session finished. The start still
   * owes startForeground, so it has to post something; the card `finish` left behind is the right
   * thing, because posting a placeholder and then removing it would delete that card.
   */
  fun startAfterFinish(keptFinal: LiveAlertPayload?, alreadyForeground: Boolean): StartAfterFinish =
    when {
      alreadyForeground -> StartAfterFinish.Nothing
      keptFinal != null -> StartAfterFinish.Keep(keptFinal)
      else -> StartAfterFinish.Placeholder
    }

  sealed interface StartAfterFinish {
    /** The service is already foreground; this start owes nothing. */
    data object Nothing : StartAfterFinish

    /** Post this final payload as the foreground obligation and finish with it. */
    data class Keep(val payload: LiveAlertPayload) : StartAfterFinish

    /** No final card was kept: a placeholder satisfies the obligation and is then removed. */
    data object Placeholder : StartAfterFinish
  }

  /**
   * A foreground-service notification is exempt from the platform's REASON_TIMEOUT cancellation
   * (NotificationManagerService excludes FLAG_FOREGROUND_SERVICE), so the builder timeout never
   * removes the card the service owns. The service therefore needs its own deadline: the last
   * heartbeat is older than [SERVICE_STALE_MS] means JavaScript stopped driving the session.
   *
   * Both arguments must come from the same clock. `Handler.postDelayed` runs on uptime, which
   * stops during deep sleep, so wall time would charge a sleeping device as controller failure
   * and delete a healthy card on the first tick after wake.
   */
  fun serviceExpired(lastHeartbeatAt: Long, now: Long): Boolean =
    now - lastHeartbeatAt >= SERVICE_STALE_MS
}
