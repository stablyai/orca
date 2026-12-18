import { useEffect, useRef, useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'
import { loadHostCatalog } from '../host-catalog/host-store'
import { pushDeliveryTest } from '../notifications/push-registration/mobile-push-delivery-test-operations'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from './settings-screen-frame'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import * as Notifications from 'expo-notifications'
import { waitForPushFallback } from '../notifications/push-registration/push-fallback'
import {
  getHostPushSupported,
  getHostPushSupportCompletion
} from '../notifications/push-registration'
import { formatMobileNativeChatDuration } from '../session/native-chat/transcript/messages/native-chat-turn-status-copy'
import type { Translate } from '../i18n/mobile-i18n'
import { getNotificationPermissionState } from '../notifications/delivery-policy/notification-permissions'
import { loadPushNotificationsEnabled } from '../storage/preferences'
import { loadNotificationDeliveryPreferences } from '../notifications/delivery-policy/notification-delivery-preferences'
import {
  DESKTOP_NOTIFICATION_CHANNEL_ID,
  ensureDesktopNotificationChannel
} from '../notifications/foreground-delivery/desktop-notification-channel'

export function NotificationDisplayTest({ onTroubleshoot }: { onTroubleshoot: () => void }) {
  const t = useMobileTranslation()
  const busy = useRef(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const [hostIds, setHostIds] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // Connected hosts too old to push; each shows the update notice under the test.
  const [outdatedHostIds, setOutdatedHostIds] = useState<readonly string[]>([])
  const clients = useAllHostClients(hostIds)
  useEffect(() => {
    void loadHostCatalog()
      .then((hosts) => setHostIds(hosts.map((host) => host.id)))
      .catch(() =>
        setMessage(
          t('settings.notificationDisplayTest.loadFailed', 'Could not load paired desktops.')
        )
      )
  }, [t])
  const run = async () => {
    if (busy.current) {
      return
    }
    busy.current = true
    const controller = new AbortController()
    pending.current = controller
    const connected = clients
      .filter((entry) => entry.state === 'connected')
      .map((entry) => ({
        ...entry,
        support: getHostPushSupportCompletion(entry.hostId, entry.client)
      }))
    const isCurrent = () =>
      !controller.signal.aborted &&
      connected.every(
        ({ hostId, client, support }) =>
          !support?.signal.aborted && getHostPushSupportCompletion(hostId, client) === support
      )
    setSending(true)
    setMessage(null)
    setOutdatedHostIds([])
    const localTest = async (reason: string, liveFallback = false) => {
      const { sound } = await loadNotificationDeliveryPreferences()
      await ensureDesktopNotificationChannel()
      if (!isCurrent()) {
        return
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
      // An empty reason: the hosts too old to push show as update notices instead.
      setMessage(
        (liveFallback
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
      )
    }
    try {
      if (!(await loadPushNotificationsEnabled())) {
        throw new Error(
          t(
            'settings.notificationDisplayTest.disabled',
            'Notifications are turned off in Orca. Enable notifications and try again.'
          )
        )
      }
      if (!(await getNotificationPermissionState()).granted) {
        throw new Error(
          t(
            'settings.notificationDisplayTest.osDisabled',
            'Notifications are turned off in system settings. Allow notifications and try again.'
          )
        )
      }
      if (hostIds.length === 0) {
        throw new Error(
          t('settings.notificationDisplayTest.pairDesktop', 'Pair a desktop and try again.')
        )
      }
      if (connected.length === 0) {
        throw new Error(
          t('settings.notificationDisplayTest.connectDesktop', 'Connect a desktop and try again.')
        )
      }
      // Local-only registers no push token, so a gateway test could only fail or wait on one.
      if ((await loadNotificationDeliveryPreferences()).localOnly) {
        await localTest(
          t(
            'settings.notificationDisplayTest.localOnly',
            'Local notifications only is on, so alerts come over the live connection instead of push.'
          ),
          true
        )
        return
      }
      const fallback = connected.every(({ hostId }) => getHostPushSupported(hostId) === false)
        ? 'unsupported-host'
        : await waitForPushFallback(
            connected.map(({ support }) => support),
            controller.signal
          )
      if (!isCurrent()) {
        return
      }
      if (fallback === 'unsupported-host') {
        // Read after the wait: a host still answering before it reads unsupported now.
        setOutdatedHostIds(
          connected
            .filter(({ hostId }) => getHostPushSupported(hostId) === false)
            .map(({ hostId }) => hostId)
        )
        await localTest('', true)
        return
      }
      if (fallback === 'no-token') {
        await localTest(
          t(
            'settings.notificationDisplayTest.noToken',
            'No push token is available on this phone.'
          ),
          true
        )
        return
      }
      // Hosts known to lack push, then those that refuse the test as too old; each gets the update notice.
      const outdated = connected
        .filter(({ hostId }) => getHostPushSupported(hostId) === false)
        .map(({ hostId }) => hostId)
      const pushHosts = connected.filter(({ hostId }) => getHostPushSupported(hostId) !== false)
      let unavailable: string | null = null
      let clockSkewMessage: string | null = null
      for (const { client, hostId } of pushHosts) {
        const reply = await pushDeliveryTest.request(client, null, {
          timeoutMs: 20000,
          failWhenDisconnected: true
        })
        const delivered = pushDeliveryTest.interpret(reply)
        if (!delivered.accepted) {
          const code = reply.ok ? undefined : reply.error?.code
          if (code === 'forbidden' || code === 'method_not_found') {
            outdated.push(hostId)
            continue
          }
          throw new Error(
            t(
              'settings.notificationDisplayTest.desktopUnreachable',
              'Could not reach the desktop. Try again.'
            )
          )
        }
        const result = delivered.value
        if (result?.accepted) {
          setMessage(
            t(
              'settings.notificationDisplayTest.accepted',
              'Accepted by Orca’s push service. Check for the notification.'
            )
          )
          return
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
      if (clockSkewMessage === null && unavailable === null && isCurrent()) {
        setOutdatedHostIds(outdated)
      }
      await localTest(clockSkewMessage ?? unavailable ?? '')
    } catch (error) {
      if (!isCurrent()) {
        return
      }
      setMessage(
        error instanceof Error
          ? error.message
          : t('settings.notificationDisplayTest.sendFailed', 'Could not send push test.')
      )
    } finally {
      controller.abort()
      if (pending.current === controller) {
        pending.current = null
      }
      busy.current = false
      setSending(false)
    }
  }
  return (
    <SettingsSection
      title={t(
        'settings.notificationDisplayTest.troubleReceivingAlerts',
        'Having trouble receiving alerts?'
      )}
      footer={
        <>
          <SettingsNote>
            {t(
              'settings.notificationDisplayTest.description',
              'Test push delivery, or a local notification when push is unavailable.'
            )}
          </SettingsNote>
          {message ? <SettingsNote alert>{message}</SettingsNote> : null}
        </>
      }
    >
      <ListRow
        key="send"
        title={t('settings.notificationDisplayTest.sendButton', 'Send test notification')}
        value={sending ? t('settings.notificationDisplayTest.sending', 'Sending…') : undefined}
        accessibilityLabel={
          sending
            ? t('settings.notificationDisplayTest.sending', 'Sending…')
            : t('settings.notificationDisplayTest.sendButton', 'Send test notification')
        }
        disabled={sending}
        onPress={() => void run()}
      />
      {outdatedHostIds.map((hostId) => (
        <HostUpdateNotice
          key={hostId}
          hostId={hostId}
          variant="row"
          feature={t(
            'settings.notificationDisplayTest.needsNewerOrca',
            'Push notifications need a newer version.'
          )}
        />
      ))}
      <ListRow
        key="troubleshoot"
        title={t('settings.notificationDisplayTest.troubleshooting', 'Troubleshooting')}
        navigates
        onPress={onTroubleshoot}
      />
    </SettingsSection>
  )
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
