export type RuntimeEnvironmentSubscriptionHandle = {
  unsubscribe: () => void
  sendBinary: (bytes: Uint8Array<ArrayBufferLike>) => void
  trySendBinary?: (bytes: Uint8Array<ArrayBufferLike>) => Promise<boolean>
}
