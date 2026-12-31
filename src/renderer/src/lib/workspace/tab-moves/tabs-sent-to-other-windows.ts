import { useSyncExternalStore } from 'react'

/** Long enough for this window to have seen the tab leave. */
const KEEP_MS = 10_000

type SentTabs = ReadonlyMap<string, string>

let sent: SentTabs = new Map()
const listeners = new Set<() => void>()

function update(change: (tabs: Map<string, string>) => void): void {
  const next = new Map(sent)
  change(next)
  sent = next
  listeners.forEach((listener) => listener())
}

/** This window never sees the tab again, so only the move says where its thread went. */
export function noteTabSentToOtherWindow(paneTabId: string, workspaceKey: string): void {
  update((tabs) => tabs.set(paneTabId, workspaceKey))
  setTimeout(
    () =>
      update((tabs) => {
        if (tabs.get(paneTabId) === workspaceKey) {
          tabs.delete(paneTabId)
        }
      }),
    KEEP_MS
  )
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Tabs that just left for a workspace another window shows, by the tab ID in their pane keys. */
export function useTabsSentToOtherWindows(): SentTabs {
  return useSyncExternalStore(subscribe, () => sent)
}
