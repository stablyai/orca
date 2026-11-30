import { useCallback, useSyncExternalStore } from 'react'

// Why: remounting a hidden chat rebuilds its transcript and took 1-5 s, so a visited chat stays mounted until its tab
// closes, as in v1.4.281.

/** Which chat views stay mounted across the window: every chat shown since launch whose tab is still open. Each
 *  change notifies only the tabs whose membership changed. */
class ChatViewRetention {
  private retained = new Set<string>()
  private listenersByTab = new Map<string, Set<() => void>>()

  /** Chats shown now join the retained set. */
  show(tabIds: readonly string[]): void {
    const added: string[] = []
    for (const id of tabIds) {
      if (!this.retained.has(id)) {
        this.retained.add(id)
        added.push(id)
      }
    }
    this.notify(added)
  }

  /** A closed tab leaves it. */
  forget(tabIds: ReadonlySet<string>): void {
    this.notify([...tabIds].filter((id) => this.retained.delete(id)))
  }

  private notify(changed: readonly string[]): void {
    const listeners = new Set<() => void>()
    for (const id of changed) {
      this.listenersByTab.get(id)?.forEach((listener) => listeners.add(listener))
    }
    listeners.forEach((listener) => listener())
  }

  subscribe(tabIds: ReadonlySet<string>, listener: () => void): () => void {
    for (const id of tabIds) {
      let listeners = this.listenersByTab.get(id)
      if (!listeners) {
        listeners = new Set()
        this.listenersByTab.set(id, listeners)
      }
      listeners.add(listener)
    }
    return () => {
      for (const id of tabIds) {
        const listeners = this.listenersByTab.get(id)
        listeners?.delete(listener)
        if (listeners?.size === 0) {
          this.listenersByTab.delete(id)
        }
      }
    }
  }

  /** The retained tabs among `tabIds`, walking only the small retained set. */
  retainedAmong(tabIds: ReadonlySet<string>): string {
    // Walks the smaller set: a workspace owns few chats, while every visited chat stays retained.
    const [small, large] =
      tabIds.size < this.retained.size ? [tabIds, this.retained] : [this.retained, tabIds]
    return [...small]
      .filter((id) => large.has(id))
      .sort()
      .join('\n')
  }
}

export const chatViewRetention = new ChatViewRetention()

/** This layer's retained tabs as a stable key; only a change to one of its own tabs wakes it. */
export function useRetainedChatViewKey(ownedTabIds: ReadonlySet<string>): string {
  const subscribe = useCallback(
    (listener: () => void) => chatViewRetention.subscribe(ownedTabIds, listener),
    [ownedTabIds]
  )
  return useSyncExternalStore(subscribe, () => chatViewRetention.retainedAmong(ownedTabIds))
}
