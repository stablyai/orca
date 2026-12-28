import { serverSubscriptionControls } from '../../../runtime/environments/subscriptions/server-subscription-controls'
import { ipcMain } from 'electron'
import type {
  PendingRuntimeSubscription,
  RetainedRemoteRuntimeSubscription
} from '../../../runtime/environments/subscriptions/runtime-environment-subscription-setup'
export function registerRuntimeEnvironmentSubscriptionControls(
  pendingSubscriptions: Map<string, PendingRuntimeSubscription>,
  remoteRuntimeSubscriptions: Map<string, RetainedRemoteRuntimeSubscription>
): void {
  const { unsubscribe, sendBinaryToOwnedSubscription } = serverSubscriptionControls({
    pendingSubscriptions,
    remoteRuntimeSubscriptions
  })
  ipcMain.handle('runtimeEnvironments:unsubscribe', (event, args: { subscriptionId: string }) =>
    unsubscribe(event.sender.id, args.subscriptionId)
  )
  ipcMain.on(
    'runtimeEnvironments:subscriptionBinary',
    (event, args: { subscriptionId?: unknown; bytes?: unknown }) => {
      sendBinaryToOwnedSubscription(event.sender.id, args)
    }
  )
  ipcMain.handle(
    'runtimeEnvironments:sendSubscriptionBinary',
    (event, args: { subscriptionId?: unknown; bytes?: unknown }): boolean =>
      sendBinaryToOwnedSubscription(event.sender.id, args)
  )
}
