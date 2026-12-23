import type { ChatReference, ChatTabTarget } from '@/lib/agent-session/linked-chat-reference'

// Group is deliberately absent from the key. A second request for the same view
// changes where the tab should land without publishing a second layout command.
export function placementKey(ref: Omit<ChatReference, 'id'> & { id?: string }): string {
  return JSON.stringify([
    ref.destinationHost,
    ref.destination,
    ref.owner,
    ref.source,
    ref.session,
    ref.id
  ])
}

export function createPlacementQueue() {
  const pending = new Map<string, ChatTabTarget>()
  return (key: string, target: ChatTabTarget, begin: (finish: () => ChatTabTarget) => void) => {
    const joined = pending.has(key)
    pending.set(key, target)
    if (joined) {
      return
    }
    const finish = () => {
      const latest = pending.get(key) ?? target
      pending.delete(key)
      return latest
    }
    try {
      begin(finish)
    } catch (error) {
      finish()
      throw error
    }
  }
}
