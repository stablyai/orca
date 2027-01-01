import { shownNow } from '../../account/computers/use-account-computers'
import { peekSettledHostList } from '../../host-catalog/host-list-load-sharing'
import { translate } from '../../i18n/mobile-i18n'
import { loadNotificationDeliveryPreferences } from '../../notifications/delivery-policy/notification-delivery-preferences'
import { setNotificationDeliveryPreferences } from '../../notifications/push-registration'
import { nativeNotificationSettingsOperations } from '../../settings/native-notification-settings-operations'
import { runNotificationDisplayTest } from '../../settings/run-notification-display-test'
import type { RpcClientContextValue } from '../../transport/connection/rpc-client-context-contract'
import type { BridgeAppAction, BridgeAppActResult } from '../bridge/app-page/bridge-app-page'

const NOTIFICATION_ACTIONS = [
  'notification-permission',
  'notification-preference',
  'notification-delivery',
  'notification-test',
  'stop-notification-test',
  'open-system-settings'
] as const
type NotificationAction = Extract<
  BridgeAppAction,
  { action: (typeof NOTIFICATION_ACTIONS)[number] }
>

// One test runs at a time; the page that started it may leave before it ends.
let testing: { readonly run: string; readonly stop: AbortController } | null = null

export function isNotificationAction(act: BridgeAppAction): act is NotificationAction {
  return NOTIFICATION_ACTIONS.some((action) => action === act.action)
}

/** What the page's Notifications screen asks of the phone. */
export async function serveNotificationAct(
  act: NotificationAction,
  connections: RpcClientContextValue
): Promise<BridgeAppActResult> {
  switch (act.action) {
    case 'notification-permission':
      return {
        done: true,
        value: await nativeNotificationSettingsOperations.permission(act.request)
      }
    case 'notification-preference':
      return {
        done: true,
        value: await nativeNotificationSettingsOperations.preference(act.enabled)
      }
    case 'notification-delivery':
      if (act.value !== undefined) {
        await setNotificationDeliveryPreferences(act.value)
        return { done: true }
      }
      return { done: true, value: await loadNotificationDeliveryPreferences() }
    case 'stop-notification-test':
      if (testing?.run === act.run) {
        testing.stop.abort()
      }
      return { done: true }
    case 'open-system-settings':
      await nativeNotificationSettingsOperations.openSettings()
      return { done: true }
    case 'notification-test': {
      const hostIds = shownNow([...(peekSettledHostList()?.catalog ?? [])]).map(({ id }) => id)
      const connected = hostIds.flatMap((hostId) => {
        const client = connections.getExistingClient(hostId)
        return client !== null && connections.getState(hostId) === 'connected'
          ? [{ hostId, client }]
          : []
      })
      testing?.stop.abort()
      const running = new AbortController()
      testing = { run: act.run, stop: running }
      const { message, outdatedHostIds } = await runNotificationDisplayTest({
        paired: hostIds.length,
        connected,
        signal: running.signal,
        t: translate
      })
      return {
        done: true,
        value: running.signal.aborted
          ? { message: null, outdatedHostIds: [] }
          : { message, outdatedHostIds: [...outdatedHostIds] }
      }
    }
  }
}
