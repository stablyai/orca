import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

type ClientIssues = {
  pending: Map<string, symbol>
  listeners: Set<() => void>
}

const issues = new WeakMap<MobileNativeChatMcpAppViewSource['client'], ClientIssues>()

// A reply may be lost after the transcript has already unmounted the requesting row.
export function mobileMcpAppOutcome(
  { client, sessionId }: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId: string | undefined
) {
  const key = JSON.stringify([sessionId, itemId, viewId])
  const saved: ClientIssues = issues.get(client) ?? { pending: new Map(), listeners: new Set() }
  issues.set(client, saved)
  const snapshot = (): symbol | undefined => saved.pending.get(key)
  const notify = (): void => {
    for (const listener of saved.listeners) {
      listener()
    }
  }
  return {
    snapshot,
    subscribe(listener: () => void) {
      saved.listeners.add(listener)
      return () => {
        saved.listeners.delete(listener)
      }
    },
    markUnknown() {
      saved.pending.set(key, Symbol())
      notify()
    },
    acknowledge(token: symbol) {
      if (snapshot() === token) {
        saved.pending.delete(key)
        notify()
      }
    }
  }
}
