// Fence removed panes against late spawns that would recreate missing membership.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { patchDeltaWorktreeKeysBetween } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-patch-lineage'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  BatchableDurableProfileStateMutation,
  DurableProfileStateMutation
} from '../../loading-store/store-runtime-state'
import { diffStringSets } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../../runtime/terminal/surface/layout-cache-oracle-gate'

// Five minutes covers credential/connect/relay waits; unique pane IDs make longer fences harmless apart from memory.
export const CLOSED_PANE_BINDING_FENCE_MS = 5 * 60_000

const closedAtByPaneKey = new Map<string, number>()
const fenceListeners = new Set<(paneKey: string) => void>()

/** Told after the write that fenced a pane, which may still have been rolled back. */
export function onPaneFenced(listener: (paneKey: string) => void): () => void {
  fenceListeners.add(listener)
  return () => {
    fenceListeners.delete(listener)
  }
}

function fencePane(paneKey: string, closedAt: number): void {
  closedAtByPaneKey.set(paneKey, closedAt)
  fenceListeners.forEach((listener) => queueMicrotask(() => listener(paneKey)))
}

type SessionsRead = {
  hostIds: () => readonly WorkspaceSessionPartitionId[]
  getSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState | null | undefined
}

type Fence = { sessions: SessionsRead; fences: boolean }

type Layouts = WorkspaceSessionState['terminalLayoutsByTabId'] | undefined

function paneKeysIn(
  layoutsByHost: readonly Layouts[],
  tabIds: ReadonlySet<string> | null
): Set<string> {
  const keys = new Set<string>()
  for (const layouts of layoutsByHost) {
    for (const tabId of tabIds ?? Object.keys(layouts ?? {})) {
      const layout = layouts?.[tabId]
      if (layout?.root) {
        for (const leafId of collectLayoutLeafIdsInOrder(layout.root)) {
          keys.add(`${tabId}:${leafId}`)
        }
      }
    }
  }
  return keys
}

/** Tabs whose layout record a write replaced in any partition: writes replace what they change,
 *  so every other tab's panes are the same on both sides and cannot be added or removed. */
function changedTabIds(
  beforeSessions: readonly (WorkspaceSessionState | null | undefined)[],
  afterSessions: readonly (WorkspaceSessionState | null | undefined)[],
  before: readonly Layouts[],
  after: readonly Layouts[]
): Set<string> {
  const changed = new Set<string>()
  before.forEach((previous, at) => {
    const next = after[at]
    if (previous === next) {
      return
    }
    const prevSession = beforeSessions[at]
    const nextSession = afterSessions[at]
    const deltaWorktrees =
      prevSession && nextSession ? patchDeltaWorktreeKeysBetween(prevSession, nextSession) : null
    if (deltaWorktrees !== null) {
      for (const wt of deltaWorktrees) {
        for (const tab of prevSession?.tabsByWorktree?.[wt] ?? []) {
          if (previous?.[tab.id] !== next?.[tab.id]) {
            changed.add(tab.id)
          }
        }
        for (const tab of nextSession?.tabsByWorktree?.[wt] ?? []) {
          if (previous?.[tab.id] !== next?.[tab.id]) {
            changed.add(tab.id)
          }
        }
      }
      return
    }
    for (const tabId of Object.keys(previous ?? {})) {
      if (previous?.[tabId] !== next?.[tabId]) {
        changed.add(tabId)
      }
    }
    for (const tabId of Object.keys(next ?? {})) {
      if (previous?.[tabId] !== next?.[tabId]) {
        changed.add(tabId)
      }
    }
  })
  return changed
}

/** Wrap main-owned mutations with the closed-pane binding fence. */
export function fencedIfLayoutOwner<V>(
  fence: () => Fence | null,
  mutate: () => BatchableDurableProfileStateMutation<V>
): () => BatchableDurableProfileStateMutation<V>
export function fencedIfLayoutOwner<V>(
  fence: () => Fence | null,
  mutate: () => DurableProfileStateMutation<V>
): () => DurableProfileStateMutation<V>
export function fencedIfLayoutOwner<V>(
  fence: () => Fence | null,
  mutate: () => DurableProfileStateMutation<V>
): () => DurableProfileStateMutation<V> {
  return () => {
    const plan = fence()
    return plan ? fencingRemovedPanes(plan.sessions, plan.fences, mutate) : mutate()
  }
}

/** Close/take-back writes add fences; other partition writes only lift them. */
export function partitionsFence(
  hostIds: readonly WorkspaceSessionPartitionId[],
  getSession: SessionsRead['getSession'],
  fences: boolean
): Fence {
  return { sessions: { hostIds: () => hostIds, getSession }, fences }
}

/** Layout closes fence, creates lift, other commands leave fences unchanged. */
export function layoutCommandFence(
  type: LayoutCommand['type'],
  hostIds: readonly WorkspaceSessionPartitionId[],
  getSession: SessionsRead['getSession']
): Fence | null {
  if (type === 'closePane' || type === 'closeTabs' || type === 'movePaneToTab') {
    return partitionsFence(hostIds, getSession, true)
  }
  if (type === 'createTerminalTab' || type === 'splitPane') {
    return partitionsFence(hostIds, getSession, false)
  }
  return null
}

/** Fence removals, lift explicit recreations, and restore changed fences on rollback. */
function fencingRemovedPanes<V>(
  sessions: SessionsRead,
  fences: boolean,
  write: () => DurableProfileStateMutation<V>
): DurableProfileStateMutation<V> {
  // Capture partitions before a close can remove its own holder.
  const hostIds = [...sessions.hostIds()]
  const sessionsOf = () => hostIds.map((id) => sessions.getSession(id))
  const beforeSessions = sessionsOf()
  const beforeLayouts = beforeSessions.map((session) => session?.terminalLayoutsByTabId)
  // Read before the write: the check must fail if a write edited a layout record in place.
  const wholeBefore =
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled()
      ? paneKeysIn(beforeLayouts, null)
      : null
  const result = write()
  const afterSessions = sessionsOf()
  const afterLayouts = afterSessions.map((session) => session?.terminalLayoutsByTabId)
  const tabIds = changedTabIds(beforeSessions, afterSessions, beforeLayouts, afterLayouts)
  const before = paneKeysIn(beforeLayouts, tabIds)
  const after = paneKeysIn(afterLayouts, tabIds)
  if ((import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') && wholeBefore) {
    verifyChangedPaneKeys(
      { before, after },
      { before: wholeBefore, after: paneKeysIn(afterLayouts, null) }
    )
  }
  const now = Date.now()
  const changed = new Map<string, number | undefined>()
  const set = (paneKey: string, closedAt: number | undefined): void => {
    if (!changed.has(paneKey)) {
      changed.set(paneKey, closedAtByPaneKey.get(paneKey))
    }
    if (closedAt === undefined) {
      closedAtByPaneKey.delete(paneKey)
    } else {
      fencePane(paneKey, closedAt)
    }
  }
  for (const [paneKey, closedAt] of closedAtByPaneKey) {
    if (
      (after.has(paneKey) && !before.has(paneKey)) ||
      now - closedAt >= CLOSED_PANE_BINDING_FENCE_MS
    ) {
      set(paneKey, undefined)
    }
  }
  if (fences) {
    for (const paneKey of before) {
      if (!after.has(paneKey)) {
        set(paneKey, now)
      }
    }
  }
  if (changed.size === 0 || !result.rollback) {
    return result
  }
  const rollback = result.rollback
  return {
    ...result,
    rollback: () => {
      rollback()
      for (const [paneKey, closedAt] of changed) {
        if (closedAt === undefined) {
          closedAtByPaneKey.delete(paneKey)
        } else {
          closedAtByPaneKey.set(paneKey, closedAt)
        }
      }
    }
  }
}

type PaneKeyChange = { before: ReadonlySet<string>; after: ReadonlySet<string> }

const onlyIn = (left: ReadonlySet<string>, right: ReadonlySet<string>): Set<string> =>
  new Set([...left].filter((key) => !right.has(key)))

/** Cache oracle: the changed tabs' panes added and removed what every pane's would. */
function verifyChangedPaneKeys(scoped: PaneKeyChange, whole: PaneKeyChange): void {
  const diffs = [
    diffStringSets(
      'removed',
      onlyIn(scoped.before, scoped.after),
      onlyIn(whole.before, whole.after)
    ),
    diffStringSets('added', onlyIn(scoped.after, scoped.before), onlyIn(whole.after, whole.before))
  ].filter((diff): diff is string => diff !== null)
  if (diffs.length > 0) {
    failMainLayoutCacheOracle('closed-pane-fence-changed-tabs', `panes=${whole.after.size}`, diffs)
  }
}

/** A pane main closed because its terminal ended: a window spawn that was already on its way must not bring it back. */
export function fenceExitClosedPane(paneKey: string): void {
  fencePane(paneKey, Date.now())
}

export function isClosedPaneFenced(paneKey: string): boolean {
  const closedAt = closedAtByPaneKey.get(paneKey)
  if (closedAt === undefined) {
    return false
  }
  if (Date.now() - closedAt >= CLOSED_PANE_BINDING_FENCE_MS) {
    closedAtByPaneKey.delete(paneKey)
    return false
  }
  return true
}
