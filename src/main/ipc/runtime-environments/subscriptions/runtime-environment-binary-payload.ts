import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  PendingRuntimeSubscription,
  RetainedRemoteRuntimeSubscription
} from './runtime-environment-subscription-setup'
export function toBinaryPayload(value: unknown): Uint8Array<ArrayBufferLike> | null {
  if (value instanceof Uint8Array) {
    return value
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value)
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return null
}

export function registerRuntimeEnvironmentSubscriptionControls(
  pendingSubscriptions: Map<string, PendingRuntimeSubscription>,
  remoteRuntimeSubscriptions: Map<string, RetainedRemoteRuntimeSubscription>,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:unsubscribe',
    (event, args: { subscriptionId: string }): { unsubscribed: boolean } => {
      const pending = pendingSubscriptions.get(args.subscriptionId)
      if (pending?.ownerWebContentsId === event.sender.id) {
        pending.close()
        return { unsubscribed: true }
      }
      const subscription = remoteRuntimeSubscriptions.get(args.subscriptionId)
      if (!subscription || subscription.ownerWebContentsId !== event.sender.id) {
        return { unsubscribed: false }
      }
      remoteRuntimeSubscriptions.delete(args.subscriptionId)
      subscription.close()
      return { unsubscribed: true }
    }
  )
  const sendBinaryToOwnedSubscription = (
    senderId: number,
    args: { subscriptionId?: unknown; bytes?: unknown }
  ): boolean => {
    if (typeof args.subscriptionId !== 'string') {
      return false
    }
    const bytes = toBinaryPayload(args.bytes)
    if (!bytes) {
      return false
    }
    const subscription = remoteRuntimeSubscriptions.get(args.subscriptionId)
    if (subscription?.ownerWebContentsId !== senderId) {
      return false
    }
    return subscription.sendBinary(bytes)
  }
  ipcMain.on(
    'runtimeEnvironments:subscriptionBinary',
    (event, args: { subscriptionId?: unknown; bytes?: unknown }) => {
      sendBinaryToOwnedSubscription(event.sender.id, args)
    }
  )
  ipc.handle(
    'runtimeEnvironments:sendSubscriptionBinary',
    (event, args: { subscriptionId?: unknown; bytes?: unknown }): boolean =>
      sendBinaryToOwnedSubscription(event.sender.id, args)
  )
}
