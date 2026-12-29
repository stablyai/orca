import * as Notifications from 'expo-notifications'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { Translate } from '../i18n/mobile-i18n'
import { loadNotificationDeliveryPreferences } from '../notifications/delivery-policy/notification-delivery-preferences'
import { getNotificationPermissionState } from '../notifications/delivery-policy/notification-permissions'
import {
  DESKTOP_NOTIFICATION_CHANNEL_ID,
  ensureDesktopNotificationChannel
} from '../notifications/foreground-delivery/desktop-notification-channel'
import {
  getHostPushSupported,
  getHostPushSupportCompletion
} from '../notifications/push-registration'
import { pushDeliveryTest } from '../notifications/push-registration/mobile-push-delivery-test-operations'
import { waitForPushFallback } from '../notifications/push-registration/push-fallback'
import { formatMobileNativeChatDuration } from '../session/native-chat/transcript/messages/native-chat-turn-status-copy'
import { loadPushNotificationsEnabled } from '../storage/preferences'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { NotificationDisplayTestResult } from './notification-display-test-result'

const NOTHING: NotificationDisplayTestResult = { message: null, outdatedHostIds: [] }

/** Never says why a test failed once its computers have reconnected: that answer is about the old connections. */
export async function runNotificationDisplayTest(
  args: Parameters<typeof attemptTest>[0]
): Promise<NotificationDisplayTestResult> {
  const supports = supportOf(args.connected)
  try {
    return await attemptTest(args)
  } catch (error) {
    if (args.signal.aborted || !stillConnected(supports)) {
      return NOTHING
    }
    throw error
  }
}

type Connected = readonly { readonly hostId: string; readonly client: RpcClient }[]

const supportOf = (connected: Connected) =>
  connected.map((entry) => ({
    ...entry,
    support: getHostPushSupportCompletion(entry.hostId, entry.client)
  }))

const stillConnected = (connected: ReturnType<typeof supportOf>): boolean =>
  connected.every(
    ({ hostId, client, support }) =>
      !support?.signal.aborted && getHostPushSupportCompletion(hostId, client) === support
  )

/** Sends a real push where a connected computer can, else shows a local notification; the result says which in words. */
async function attemptTest(args: {
  /** How many computers are paired, connected or not. */
  paired: number
  connected: Connected
  signal: AbortSignal
  t: Translate
}): Promise<NotificationDisplayTestResult> {
  const { t } = args
  const connected = supportOf(args.connected)
  const isCurrent = (): boolean => !args.signal.aborted && stillConnected(connected)
  const refusal = await phoneRefusal(args.paired, connected.length, t)
  if (refusal !== null) {
    return isCurrent() ? { message: refusal, outdatedHostIds: [] } : NOTHING
  }
  const lacksPush = ({ hostId }: { hostId: string }): boolean =>
    getHostPushSupported(hostId) === false
  const localTest = async (
    reason: string,
    outdatedHostIds: readonly string[],
    liveFallback: boolean
  ): Promise<NotificationDisplayTestResult> => {
    try {
      return (await showLocalTest(isCurrent, t))
        ? { message: localTestCopy(reason, liveFallback, t), outdatedHostIds }
        : NOTHING
    } catch (error) {
      // The computers that need updating are known by now, whatever the phone did.
      if (outdatedHostIds.length === 0 || !isCurrent()) {
        throw error
      }
      return {
        message:
          error instanceof Error
            ? error.message
            : t('settings.notificationDisplayTest.sendFailed', 'Could not send push test.'),
        outdatedHostIds
      }
    }
  }

  const fallback = connected.every(lacksPush)
    ? 'unsupported-host'
    : await waitForPushFallback(
        connected.map(({ support }) => support),
        args.signal
      )
  if (!isCurrent()) {
    return NOTHING
  }
  if (fallback === 'unsupported-host') {
    // Read after the wait: a host still answering before it reads unsupported now. An empty reason: they show as update notices.
    const outdated = connected.filter(lacksPush).map(({ hostId }) => hostId)
    return localTest('', outdated, true)
  }
  if (fallback === 'no-token') {
    const reason = t(
      'settings.notificationDisplayTest.noToken',
      'No push token is available on this phone.'
    )
    return localTest(reason, [], true)
  }
  // Hosts known to lack push, then those that refuse the test as too old; each gets the update notice.
  const outdated = connected.filter(lacksPush).map(({ hostId }) => hostId)
  let unavailable: string | null = null
  let clockSkewMessage: string | null = null
  let transportFailed = false
  for (const { client, hostId } of connected.filter((entry) => !lacksPush(entry))) {
    if (!isCurrent()) {
      return NOTHING
    }
    const reply = await pushDeliveryTest
      .request(client, null, {
        timeoutMs: 20000,
        failWhenDisconnected: true,
        signal: args.signal
      })
      .catch(() => null)
    if (!isCurrent()) {
      return NOTHING
    }
    const code = reply?.ok === false ? reply.error?.code : undefined
    if (reply === null || code === 'timeout' || code === 'disconnected') {
      // This host might have sent the test already. Try the next host once.
      transportFailed = true
      continue
    }
    const delivered = pushDeliveryTest.interpret(reply)
    if (!delivered.accepted) {
      if (code === 'forbidden' || code === 'method_not_found') {
        outdated.push(hostId)
        continue
      }
      throw desktopUnreachable(t)
    }
    const result = delivered.value
    if (result?.accepted) {
      const message = t(
        'settings.notificationDisplayTest.accepted',
        'Accepted by Orca’s push service. Check for the notification.'
      )
      return { message, outdatedHostIds: [] }
    }
    // Another host may still deliver; the clock message shows only if none does, ahead of "not ready".
    if (result?.clockSkewSeconds !== undefined) {
      // Read the catalog now: a reconnect may have renamed the host since this screen opened.
      const hosts = await loadHostCatalog().catch(() => [])
      clockSkewMessage = clockSkewCopy(
        hosts.find((host) => host.id === hostId)?.name ?? hostId,
        Math.abs(result.clockSkewSeconds),
        t
      )
      continue
    }
    if (result?.reason === 'not_registered') {
      unavailable = t(
        'settings.notificationDisplayTest.registrationPending',
        'Push registration is not ready on this desktop. Try again shortly.'
      )
      continue
    }
    throw new Error(
      result?.reason === 'rate_limited'
        ? t(
            'settings.notificationDisplayTest.rateLimited',
            'Too many notifications. Try again later.'
          )
        : t(
            'settings.notificationDisplayTest.pushServiceFailed',
            'Could not send through Orca’s push service. Try again.'
          )
    )
  }
  const reason = clockSkewMessage ?? unavailable
  if (reason === null && transportFailed) {
    throw desktopUnreachable(t)
  }
  return localTest(reason ?? '', reason === null ? outdated : [], false)
}

function desktopUnreachable(t: Translate): Error {
  return new Error(
    t(
      'settings.notificationDisplayTest.desktopUnreachable',
      'Could not reach the desktop. Try again.'
    )
  )
}

async function phoneRefusal(
  paired: number,
  connected: number,
  t: Translate
): Promise<string | null> {
  if (!(await loadPushNotificationsEnabled())) {
    return t(
      'settings.notificationDisplayTest.disabled',
      'Notifications are turned off in Orca. Enable notifications and try again.'
    )
  }
  if (!(await getNotificationPermissionState()).granted) {
    return t(
      'settings.notificationDisplayTest.osDisabled',
      'Notifications are turned off in system settings. Allow notifications and try again.'
    )
  }
  if (paired === 0) {
    return t('settings.notificationDisplayTest.pairDesktop', 'Pair a desktop and try again.')
  }
  return connected === 0
    ? t('settings.notificationDisplayTest.connectDesktop', 'Connect a desktop and try again.')
    : null
}

async function showLocalTest(isCurrent: () => boolean, t: Translate): Promise<boolean> {
  const { sound } = await loadNotificationDeliveryPreferences()
  await ensureDesktopNotificationChannel()
  if (!isCurrent()) {
    return false
  }
  await Notifications.scheduleNotificationAsync({
    content: {
      title: t('settings.notificationDisplayTest.localTitle', 'Test notification'),
      body: t(
        'settings.notificationDisplayTest.localBody',
        'Local notification test from this phone.'
      ),
      sound: sound ? 'default' : false
    },
    trigger: { channelId: `${DESKTOP_NOTIFICATION_CHANNEL_ID}${sound ? '' : '-silent'}` }
  })
  return true
}

function localTestCopy(reason: string, liveFallback: boolean, t: Translate): string {
  return (
    liveFallback
      ? t(
          'settings.notificationDisplayTest.liveFallbackScheduled',
          '{{reason}} Local test scheduled. Check for the notification. Live alerts are available while Orca is running and connected.',
          { reason }
        )
      : t(
          'settings.notificationDisplayTest.localScheduled',
          '{{reason}} Local test scheduled. Check for the notification. This checks display only; it does not verify agent alert delivery.',
          { reason }
        )
  ).trim()
}

// Two minutes and up reads as a duration (2m 5s, 2h 0m 0s) instead of a raw count of seconds.
function clockSkewCopy(host: string, seconds: number, t: Translate): string {
  return seconds < 120
    ? t(
        'settings.notificationDisplayTest.hostClockSkew',
        'The clock on {{host}} is off by {{seconds}} seconds, so Orca’s push service refused it. Set its clock to the correct time and try again.',
        { host, seconds }
      )
    : t(
        'settings.notificationDisplayTest.hostClockSkewDuration',
        'The clock on {{host}} is off by {{duration}}, so Orca’s push service refused it. Set its clock to the correct time and try again.',
        { host, duration: formatMobileNativeChatDuration(seconds, t) }
      )
}
