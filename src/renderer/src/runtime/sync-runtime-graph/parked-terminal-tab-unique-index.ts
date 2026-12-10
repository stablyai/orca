import type { AppState } from '@/store/types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { isIndexKey } from '@/store/record-transitions/keyed-record-index-keys'
import {
  isOwnWorkspaceKey,
  ownWorkspaceEntries
} from '@/lib/workspace/ownership/own-workspace-entries'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'

export type UniqueTabPos = { wt: number; idx: number }
export type UniqueTabEntry = { worktreeId: string; tab: TerminalTab }

export type UniqueTerminalTabLedger = {
  source: WeakRef<AppState['tabsByWorktree']>
  byId: Map<string, UniqueTabEntry>
  tabPos: Map<string, UniqueTabPos>
  counts: Map<string, number>
  duplicateWorktrees: Map<string, Set<string>>
  byWorktree: Map<string, readonly TerminalTab[]>
  worktreeOrder: Map<string, number>
  nextWorktreeOrder: number
}

let uniqueTabsLedger: UniqueTerminalTabLedger | null = null

function addWorktreeTabsToLedger(
  ledger: UniqueTerminalTabLedger,
  worktreeId: string,
  tabs: readonly TerminalTab[]
): void {
  // Empty buckets still take their record slot so later tabs sort like a full rebuild.
  let wt = ledger.worktreeOrder.get(worktreeId)
  if (wt === undefined) {
    wt = ledger.nextWorktreeOrder++
    ledger.worktreeOrder.set(worktreeId, wt)
  }
  if (tabs.length === 0) {
    return
  }
  ledger.byWorktree.set(worktreeId, tabs)
  for (let idx = 0; idx < tabs.length; idx += 1) {
    const tab = tabs[idx]
    const prevCount = ledger.counts.get(tab.id) ?? 0
    const nextCount = prevCount + 1
    ledger.counts.set(tab.id, nextCount)
    if (nextCount === 1) {
      ledger.byId.set(tab.id, { worktreeId, tab })
      ledger.tabPos.set(tab.id, { wt, idx })
    } else {
      let dupWts = ledger.duplicateWorktrees.get(tab.id)
      if (!dupWts) {
        dupWts = new Set()
        const existing = ledger.byId.get(tab.id)
        if (existing) {
          dupWts.add(existing.worktreeId)
        }
        ledger.duplicateWorktrees.set(tab.id, dupWts)
      }
      dupWts.add(worktreeId)
      ledger.byId.delete(tab.id)
      ledger.tabPos.delete(tab.id)
    }
  }
}

function buildUniqueTerminalTabLedger(
  tabsByWorktree: AppState['tabsByWorktree']
): UniqueTerminalTabLedger {
  const ledger: UniqueTerminalTabLedger = {
    source: new WeakRef(tabsByWorktree),
    byId: new Map(),
    tabPos: new Map(),
    counts: new Map(),
    duplicateWorktrees: new Map(),
    byWorktree: new Map(),
    worktreeOrder: new Map(),
    nextWorktreeOrder: 0
  }
  // A viewed person's tabs are theirs: never this window's parked candidates.
  for (const [worktreeId, tabs] of ownWorkspaceEntries(tabsByWorktree)) {
    addWorktreeTabsToLedger(ledger, worktreeId, tabs)
  }
  return ledger
}

export function uniqueTerminalTabIndex(
  tabsByWorktree: AppState['tabsByWorktree']
): UniqueTerminalTabLedger {
  const prev = uniqueTabsLedger
  const prevSource = prev?.source.deref()
  if (prev && prevSource === tabsByWorktree) {
    return prev
  }
  if (prev && prevSource) {
    const changes = readRecordChanges(tabsByWorktree, prevSource)
    if (changes?.kind === 'addressed' && !changes.added.some(isIndexKey)) {
      const recoveredDupIds = new Set<string>()
      for (const worktreeId of changes.keys) {
        if (!isOwnWorkspaceKey(worktreeId)) {
          continue
        }
        const prevTabs = prev.byWorktree.get(worktreeId)
        if (prevTabs) {
          prev.byWorktree.delete(worktreeId)
          for (const tab of prevTabs) {
            const nextCount = (prev.counts.get(tab.id) ?? 0) - 1
            if (nextCount <= 0) {
              prev.counts.delete(tab.id)
              prev.byId.delete(tab.id)
              prev.tabPos.delete(tab.id)
              prev.duplicateWorktrees.delete(tab.id)
            } else {
              prev.counts.set(tab.id, nextCount)
              prev.duplicateWorktrees.get(tab.id)?.delete(worktreeId)
              if (nextCount === 1) {
                recoveredDupIds.add(tab.id)
              }
            }
          }
        }
        if (changes.deleted.has(worktreeId)) {
          prev.worktreeOrder.delete(worktreeId)
        }
      }
      const added = new Set(changes.added)
      const replaced = [...changes.keys].filter((key) => !added.has(key))
      for (const worktreeId of [...replaced, ...changes.added]) {
        if (!isOwnWorkspaceKey(worktreeId)) {
          continue
        }
        const nextTabs = Object.hasOwn(tabsByWorktree, worktreeId)
          ? tabsByWorktree[worktreeId]
          : undefined
        if (nextTabs) {
          addWorktreeTabsToLedger(prev, worktreeId, nextTabs)
        }
      }
      for (const tabId of recoveredDupIds) {
        if (prev.counts.get(tabId) !== 1 || prev.byId.has(tabId)) {
          continue
        }
        const remainingWt = prev.duplicateWorktrees.get(tabId)?.values().next().value
        prev.duplicateWorktrees.delete(tabId)
        if (!remainingWt) {
          continue
        }
        const remainingTabs = prev.byWorktree.get(remainingWt)
        const wt = prev.worktreeOrder.get(remainingWt)
        if (!remainingTabs || wt === undefined) {
          continue
        }
        const idx = remainingTabs.findIndex((tab) => tab.id === tabId)
        if (idx !== -1) {
          prev.byId.set(tabId, { worktreeId: remainingWt, tab: remainingTabs[idx] })
          prev.tabPos.set(tabId, { wt, idx })
        }
      }
      prev.source = new WeakRef(tabsByWorktree)
      return prev
    }
  }
  const built = buildUniqueTerminalTabLedger(tabsByWorktree)
  uniqueTabsLedger = built
  return built
}

/** Non-ambiguous terminal tabs by id so parked-PTY publication avoids scanning every workspace. */
export function indexUniqueTerminalTabsById(
  tabsByWorktree: AppState['tabsByWorktree']
): ReadonlyMap<string, UniqueTabEntry> {
  return uniqueTerminalTabIndex(tabsByWorktree).byId
}
