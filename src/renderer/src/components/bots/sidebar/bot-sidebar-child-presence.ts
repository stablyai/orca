import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

type Children = { workspaces: boolean; chats: boolean; available: boolean }
const rows = new Map<string, Children>()
const listeners = createListenerSet()
let snapshot = botSidebarHasChildren

function botSidebarHasChildren(key: string, hideChats = false): boolean {
  const row = rows.get(key)
  return !!row?.available && (row.workspaces || (!hideChats && row.chats))
}

export function hasBotSidebarChildPresence(key: string): boolean {
  return rows.has(key)
}

function publish(): void {
  snapshot = (key, hideChats) => botSidebarHasChildren(key, hideChats)
  listeners.notify()
}

/** Keep the last known chat presence when folding unmounts its reader; never start another read. */
export function setBotSidebarChildren(key: string, update: Partial<Children>): void {
  const hadRow = rows.has(key)
  const before = botSidebarHasChildren(key)
  const hadVisibleWorkspaces = botSidebarHasChildren(key, true)
  rows.set(key, { workspaces: false, chats: false, available: true, ...rows.get(key), ...update })
  if (
    !hadRow ||
    before !== botSidebarHasChildren(key) ||
    hadVisibleWorkspaces !== botSidebarHasChildren(key, true)
  ) {
    publish()
  }
}

export function pruneBotSidebarChildren(liveKeys: ReadonlySet<string>): void {
  let changed = false
  for (const key of rows.keys()) {
    if (!liveKeys.has(key)) {
      changed = true
      rows.delete(key)
    }
  }
  if (changed) {
    publish()
  }
}

export function useBotSidebarChildren(): typeof botSidebarHasChildren {
  return useSyncExternalStore(listeners.subscribe, () => snapshot)
}
