// The window's own per-tab terminal state, reconciled against main's frame by identity: a tab the
// frame dropped, or a pane it closed, takes its bindings, scrollback and startup with it.

import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { AppState } from '../../types'
import { shownOutside } from './frame-records-shown-outside'
import { recordDraft, tabBucketDraft } from '../../record-transitions/keyed-record-transitions'

const negate =
  (test: (id: string) => boolean) =>
  (id: string): boolean =>
    !test(id)

export type DroppedTabRecordsState = Pick<
  AppState,
  'tabsByWorktree' | 'terminalLayoutsByTabId' | 'ptyIdsByTabId' | 'localOnlyScrollbackByTabId'
> &
  Partial<
    Pick<
      AppState,
      'pendingStartupByTabId' | 'activeTabId' | 'activeWorktreeId' | 'activeTabIdByWorktree'
    >
  >

type Retired = { ptyIds: Set<string>; leafIds: Set<string> }

/** What left a tab the frame still shows: its closed panes and their terminals. */
function retiredOfShownTab(
  before: DroppedTabRecordsState['terminalLayoutsByTabId'][string] | undefined,
  after: DroppedTabRecordsState['terminalLayoutsByTabId'][string] | undefined
): Retired | null {
  if (!before || !after || before === after) {
    return null
  }
  const shownLeafIds = new Set(collectLeafIds(after.root))
  // A terminal moved to another pane of the same tab is still live.
  const stillBound = new Set(Object.values(after.ptyIdsByLeafId ?? {}))
  const retired: Retired = { ptyIds: new Set(), leafIds: new Set() }
  for (const leafId of collectLeafIds(before.root)) {
    const ptyId = before.ptyIdsByLeafId?.[leafId]
    // A pane rebound in place keeps its records here: a server's frames rebind its rows, and a
    // window binds its own panes before main echoes them.
    if (!shownLeafIds.has(leafId)) {
      retired.leafIds.add(leafId)
      if (ptyId && !stillBound.has(ptyId)) {
        retired.ptyIds.add(ptyId)
      }
    }
  }
  return retired.ptyIds.size > 0 || retired.leafIds.size > 0 ? retired : null
}

function omitted<T>(record: Record<string, T>, drop: (key: string) => boolean): Record<string, T> {
  let next: Record<string, T> | null = null
  for (const key of Object.keys(record)) {
    if (drop(key)) {
      next ??= { ...record }
      delete next[key]
    }
  }
  return next ?? record
}

/**
 * `after` is `before` with the frame's rows and pane trees for `keys`. Returns the window-side
 * records that no longer match, reconciled; empty when nothing left.
 */
export function droppedTerminalTabRecordsPatch(
  before: DroppedTabRecordsState,
  after: Pick<DroppedTabRecordsState, 'tabsByWorktree' | 'terminalLayoutsByTabId'> &
    Partial<Pick<AppState, 'activeTabIdByWorktree'>>,
  keys: readonly string[]
): Partial<DroppedTabRecordsState> {
  const shownIds = new Set(
    keys.flatMap((key) => (after.tabsByWorktree[key] ?? []).map((tab) => tab.id))
  )
  let dropped = keys.flatMap((key) =>
    (before.tabsByWorktree[key] ?? []).flatMap((tab) => (shownIds.has(tab.id) ? [] : [tab.id]))
  )
  if (dropped.length > 0) {
    // Rare: a tab moved to a workspace this build does not cover keeps its records.
    dropped = dropped.filter(negate(shownOutside(before.tabsByWorktree, keys)))
  }
  const retiredByTab = new Map<string, Retired>()
  for (const tabId of shownIds) {
    const retired = retiredOfShownTab(
      before.terminalLayoutsByTabId[tabId],
      after.terminalLayoutsByTabId[tabId]
    )
    if (retired) {
      retiredByTab.set(tabId, retired)
    }
  }
  if (dropped.length === 0 && retiredByTab.size === 0) {
    return {}
  }
  const droppedIds = new Set(dropped)
  const patch: Partial<DroppedTabRecordsState> = {}

  const ptyIds = recordDraft(before.ptyIdsByTabId)
  for (const tabId of droppedIds) {
    ptyIds.delete(tabId)
  }
  let scrollback = omitted(before.localOnlyScrollbackByTabId, (tabId) => droppedIds.has(tabId))
  for (const [tabId, retired] of retiredByTab) {
    const live = ptyIds.get(tabId)
    if (live?.some((ptyId) => retired.ptyIds.has(ptyId))) {
      ptyIds.set(
        tabId,
        live.filter((ptyId) => !retired.ptyIds.has(ptyId))
      )
    }
    const leaves = scrollback[tabId]
    if (leaves && Object.keys(leaves).some((leafId) => retired.leafIds.has(leafId))) {
      scrollback = scrollback === before.localOnlyScrollbackByTabId ? { ...scrollback } : scrollback
      scrollback[tabId] = omitted(leaves, (leafId) => retired.leafIds.has(leafId))
    }
  }
  const nextPtyIds = ptyIds.finish()
  if (nextPtyIds !== before.ptyIdsByTabId) {
    patch.ptyIdsByTabId = nextPtyIds
  }
  if (scrollback !== before.localOnlyScrollbackByTabId) {
    patch.localOnlyScrollbackByTabId = scrollback
  }

  // A row naming a terminal its pane no longer runs shows no binding until one comes.
  const tabsByWorktree = tabBucketDraft(after.tabsByWorktree)
  for (const key of keys) {
    const rows = tabsByWorktree.get(key)
    let nextRows: TerminalTab[] | null = null
    rows?.forEach((row, index) => {
      if (row.ptyId && retiredByTab.get(row.id)?.ptyIds.has(row.ptyId)) {
        nextRows ??= [...rows]
        nextRows[index] = { ...row, ptyId: null }
      }
    })
    if (nextRows) {
      tabsByWorktree.set(key, nextRows)
    }
  }
  const nextTabsByWorktree = tabsByWorktree.finish()
  if (nextTabsByWorktree !== after.tabsByWorktree) {
    patch.tabsByWorktree = nextTabsByWorktree
  }

  if (before.pendingStartupByTabId) {
    const pending = recordDraft(before.pendingStartupByTabId)
    for (const tabId of droppedIds) {
      pending.delete(tabId)
    }
    const nextPending = pending.finish()
    if (nextPending !== before.pendingStartupByTabId) {
      patch.pendingStartupByTabId = nextPending
    }
  }
  if (before.activeTabId && droppedIds.has(before.activeTabId)) {
    const worktreeId = before.activeWorktreeId
    const fallback = worktreeId ? (after.activeTabIdByWorktree?.[worktreeId] ?? null) : null
    patch.activeTabId = fallback && !droppedIds.has(fallback) ? fallback : null
  }
  return patch
}
