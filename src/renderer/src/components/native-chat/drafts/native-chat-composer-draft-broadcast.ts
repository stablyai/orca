const CHANNEL_NAME = 'orca-native-chat-composer-drafts'

let channel: BroadcastChannel | null = null

/** Tell other windows that this scope's saved record changed. */
export function announceNativeChatComposerDraftScope(scopeKey: string): void {
  channel?.postMessage({ scopeKey })
}

export function openNativeChatComposerDraftBroadcast(onMessage: (message: unknown) => void): void {
  if (channel || typeof BroadcastChannel === 'undefined') {
    return
  }
  channel = new BroadcastChannel(CHANNEL_NAME)
  channel.onmessage = (event) => onMessage(event.data)
  // Why: Node's channel (unit tests) would otherwise keep the process alive.
  if ('unref' in channel && typeof channel.unref === 'function') {
    channel.unref()
  }
}

export function closeNativeChatComposerDraftBroadcast(): void {
  channel?.close()
  channel = null
}
