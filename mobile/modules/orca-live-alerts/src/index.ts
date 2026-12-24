import { requireOptionalNativeModule } from 'expo-modules-core'

export type LiveAlertsCapabilities = {
  sdkInt: number
  notificationsEnabled: boolean
  /** Build.MANUFACTURER, lowercased: OEMs gate Live Updates behind their own, separate toggle. */
  manufacturer: string
  /** Android 16 (API 36) or newer, where the Live Update (promoted notification) APIs exist. */
  promotionApi: boolean
  /** NotificationManager.canPostPromotedNotifications(): the user still allows Orca's Live Updates. */
  canPostPromoted: boolean
}

/** How `show` posted the notification; `unavailable` means notifications are off or the JSON was bad. */
export type LiveAlertShowResult = 'foreground-service' | 'notification-only' | 'unavailable'

type OrcaLiveAlertsEvents = {
  /** A tap on the live notification while the app was running; `target` is its JSON target. */
  onOpenTarget: (event: { target: string }) => void
  /** The user swiped the notification away or pressed Hide; the service has already stopped. */
  onDismissed: () => void
  /** Every 3 s while the foreground service runs, even when JavaScript timers are paused. */
  onTick: () => void
  /** The service's watchdog ended the session: the card is gone and any cached payload is stale. */
  onExpired: () => void
}

type OrcaLiveAlertsNativeModule = {
  /** Subscribes to one of the events above; `remove()` on the result unsubscribes. */
  addListener<EventName extends keyof OrcaLiveAlertsEvents>(
    eventName: EventName,
    listener: OrcaLiveAlertsEvents[EventName]
  ): { remove(): void }
  getCapabilities(): LiveAlertsCapabilities
  /**
   * Posts or updates the live notification from live-alert-payload.ts JSON. The channel name and
   * description are localized, because Android settings show them.
   */
  show(
    payloadJson: string,
    channelName: string | null,
    channelDescription: string | null
  ): Promise<LiveAlertShowResult>
  /** Ends the live notification, leaving `payloadJson` as a dismissable one when given. */
  finish(payloadJson: string | null): Promise<void>
  cancel(): Promise<void>
  /** Proves JavaScript is still driving the session; a foreground service cannot be timed out. */
  heartbeat(): void
  /** Whether a live card is posted right now; false once the service watchdog removed it. */
  isShowing(): boolean
  /** The notification target the activity was launched with, removed once read. */
  consumeLaunchTarget(): string | null
  openPromotionSettings(): void
  openAppNotificationSettings(): void
  openAppDetailsSettings(): void
}

/** Null on iOS, on the web and in builds made before the module existed. */
export const OrcaLiveAlerts =
  requireOptionalNativeModule<OrcaLiveAlertsNativeModule>('OrcaLiveAlerts')
