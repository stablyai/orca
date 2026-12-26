// Prune orphaned desktop-only browser tabs on the server after a snapshot flush confirms this desktop has no URL for them.

import type { AppState } from '@/store/types'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated
} from '@/lib/workspace/ownership/window-ownership-client'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { sendToServerMain } from '../commands/layout-apply-send'
import { isEntityOpenPending } from '../intents/layout-owner-pending-tabs'

const MAX_CONCURRENT_PRUNES = 4

type PruneTask = { readonly key: string; readonly tabId: string }

export function createOrphanedDesktopOnlyTabPruner(deps: {
  environmentId: string
  getState: () => AppState
  isGated: (key: string) => boolean
  serverLayout: (key: string) => PublishedWorkspaceLayout | undefined
}): {
  onFrame: (frame: WorkspaceLayoutStreamFrame) => void
  prune: (keys: readonly string[]) => void
  close: () => void
} {
  const prunedByWs = new Map<string, Set<string>>()
  const inFlight = new Set<string>()
  const queuedKeys = new Set<string>()
  const queue: PruneTask[] = []
  const pending = new Set<string>()
  let active = 0
  let closed = false

  const clearQueue = (workspaceKey?: string): void => {
    if (workspaceKey === undefined) {
      queue.length = 0
      queuedKeys.clear()
      return
    }
    let write = 0
    for (let i = 0; i < queue.length; i++) {
      const task = queue[i]!
      if (task.key === workspaceKey) {
        queuedKeys.delete(`${task.key}\0${task.tabId}`)
      } else {
        queue[write++] = task
      }
    }
    queue.length = write
  }

  const canPruneWindow = (): string | null => {
    const ownHostId = readBrowserClientHostId()
    const hasOwnershipBridge =
      typeof window !== 'undefined' && typeof window.api?.ownership?.onChanged === 'function'
    if (!ownHostId || (hasOwnershipBridge && !hasWindowOwnershipSnapshotHydrated())) {
      return null
    }
    // Only main prunes, and only when zero secondary windows hold claims (main is implicit and never in claims).
    if (currentWindowKey() !== MAIN_WINDOW_KEY || getWindowOwnershipSnapshot().claims.length > 0) {
      return null
    }
    return ownHostId
  }

  const isEligibleOrphanTab = (key: string, tabId: string, ownHostId: string): boolean => {
    const layout = deps.serverLayout(key)
    const tab = layout?.tabs.find((t) => t.id === tabId)
    if (!layout || !tab || tab.kind !== 'browser' || tab.isPinned) {
      return false
    }
    const browserTab = layout.browserTabs.find((t) => t.id === tab.entityId)
    return Boolean(
      browserTab?.clientHost?.desktopOnly &&
      browserTab.clientHost.browserHostClientId === ownHostId &&
      !layout.browserPagesByWorkspace?.[browserTab.id]?.length &&
      !layout.browserTabStates?.[browserTab.id] &&
      !deps.getState().browserPagesByWorkspace[browserTab.id]?.length &&
      !isEntityOpenPending(key, browserTab.id)
    )
  }

  const drain = (): void => {
    while (!closed && active < MAX_CONCURRENT_PRUNES && queue.length > 0) {
      const task = queue.shift()!
      const token = `${task.key}\0${task.tabId}`
      queuedKeys.delete(token)
      const ownHostId = canPruneWindow()
      if (
        !ownHostId ||
        !deps.isGated(task.key) ||
        inFlight.has(token) ||
        prunedByWs.get(task.key)?.has(task.tabId) ||
        !isEligibleOrphanTab(task.key, task.tabId, ownHostId)
      ) {
        continue
      }
      inFlight.add(token)
      active += 1
      sendToServerMain(
        deps.environmentId,
        task.key,
        { type: 'closeTabs', tabIds: [task.tabId], recordClose: 'cleanup' },
        (reply) => {
          active -= 1
          inFlight.delete(token)
          if (!closed && reply?.ok && deps.isGated(task.key)) {
            let set = prunedByWs.get(task.key)
            if (!set) {
              set = new Set<string>()
              prunedByWs.set(task.key, set)
            }
            set.add(task.tabId)
          }
          drain()
        }
      )
    }
  }

  return {
    onFrame(frame) {
      if (frame.type === 'snapshot') {
        pending.clear()
        clearQueue()
        const isMain = currentWindowKey() === MAIN_WINDOW_KEY
        const liveByWs = new Map<string, Set<string>>()
        for (const ws of frame.workspaces) {
          if (isMain) {
            pending.add(ws.key)
          }
          if (prunedByWs.has(ws.key)) {
            liveByWs.set(ws.key, new Set(ws.layout.tabs.map((t) => t.id)))
          }
        }
        for (const [wsKey, tabIds] of prunedByWs) {
          const liveTabs = liveByWs.get(wsKey)
          if (!liveTabs) {
            prunedByWs.delete(wsKey)
            continue
          }
          for (const tabId of tabIds) {
            if (!liveTabs.has(tabId)) {
              tabIds.delete(tabId)
            }
          }
          if (tabIds.size === 0) {
            prunedByWs.delete(wsKey)
          }
        }
      } else if (frame.type === 'removed') {
        pending.delete(frame.key)
        prunedByWs.delete(frame.key)
        clearQueue(frame.key)
      } else if (frame.type === 'records') {
        for (const entry of frame.workspaces) {
          if (entry.change === 'removed') {
            pending.delete(entry.key)
            prunedByWs.delete(entry.key)
            clearQueue(entry.key)
          }
        }
      }
    },
    prune(keys) {
      if (closed || pending.size === 0 || keys.length === 0) {
        return
      }
      const ownHostId = canPruneWindow()
      if (!ownHostId) {
        return
      }
      const pagesByWs = deps.getState().browserPagesByWorkspace
      for (const key of keys) {
        if (!deps.isGated(key) || !pending.delete(key)) {
          continue
        }
        const layout = deps.serverLayout(key)
        if (!layout?.browserTabs.length) {
          continue
        }
        const orphans = new Set<string>()
        for (const t of layout.browserTabs) {
          if (
            t.clientHost?.desktopOnly &&
            t.clientHost.browserHostClientId === ownHostId &&
            !layout.browserPagesByWorkspace?.[t.id]?.length &&
            !layout.browserTabStates?.[t.id] &&
            !pagesByWs[t.id]?.length &&
            !isEntityOpenPending(key, t.id)
          ) {
            orphans.add(t.id)
          }
        }
        if (orphans.size === 0) {
          continue
        }
        const prunedTabs = prunedByWs.get(key)
        for (const t of layout.tabs) {
          if (t.kind !== 'browser' || t.isPinned || !orphans.has(t.entityId)) {
            continue
          }
          const token = `${key}\0${t.id}`
          if (!prunedTabs?.has(t.id) && !inFlight.has(token) && !queuedKeys.has(token)) {
            queuedKeys.add(token)
            queue.push({ key, tabId: t.id })
          }
        }
      }
      drain()
    },
    close() {
      closed = true
      pending.clear()
      prunedByWs.clear()
      inFlight.clear()
      clearQueue()
    }
  }
}
