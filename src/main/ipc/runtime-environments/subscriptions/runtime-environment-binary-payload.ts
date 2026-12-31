import type { RuntimeEnvironmentSubscriptionHandlerDependencies } from '../../../runtime/environments/subscriptions/runtime-environment-subscription-setup'
function toBinaryPayload(value: unknown): Uint8Array<ArrayBufferLike> | null {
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

export function serverSubscriptionControls({
  pendingSubscriptions,
  remoteRuntimeSubscriptions
}: Pick<
  RuntimeEnvironmentSubscriptionHandlerDependencies,
  'pendingSubscriptions' | 'remoteRuntimeSubscriptions'
>) {
  const unsubscribe = (senderId: number, subscriptionId: string): { unsubscribed: boolean } => {
    const pending = pendingSubscriptions.get(subscriptionId)
    if (pending?.ownerWebContentsId === senderId) {
      pending.close()
      return { unsubscribed: true }
    }
    const subscription = remoteRuntimeSubscriptions.get(subscriptionId)
    if (!subscription || subscription.ownerWebContentsId !== senderId) {
      return { unsubscribed: false }
    }
    remoteRuntimeSubscriptions.delete(subscriptionId)
    subscription.close()
    return { unsubscribed: true }
  }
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

  return { unsubscribe, sendBinaryToOwnedSubscription }
}
