// Indexed O(1) PTY lookup for mobile/paired session-tab projection passes.
// Avoids O(tabs * ptys * partitions) paneOfPty -> surfaces() -> cachedPartition() scans during
// session.tabs.listAll and session.tabs.subscribeAll at multi-thousand-worktree scale.

import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { FIRST_PANE_ID } from '../../../../shared/workspace-layout/pane-key'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPaneOf } from '../../terminal/surface/pty-pane-query'

export type MobileTerminalPtyLookup = {
  findPty: (
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    options?: { allowWorktreeOnlyMatch?: boolean }
  ) => RuntimePtyWorktreeRecord | null
  liveWorktrees: () => ReadonlySet<string>
  invalidate: () => void
}

type IndexedPtyEntry = {
  readonly order: number
  readonly pty: RuntimePtyWorktreeRecord
}

function tabPaneIndexKey(tabId: string, paneKey: string): string {
  return `${tabId}\0${paneKey}`
}

export type MobileTerminalPtySource = {
  getById: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  listAll: () => Iterable<RuntimePtyWorktreeRecord>
}

/** Captures a single main-surfaces pane reader and builds a lazy paneKey -> PTY index per slice. */
export function createMobileTerminalPtyLookup(
  source: MobileTerminalPtySource,
  capturePaneOf: () => PtyPaneOf,
  getPaneKey: (tab: RuntimeMobileSessionTerminalTab) => string
): MobileTerminalPtyLookup {
  let paneOf: PtyPaneOf | null = null
  let byTabAndPaneKey: Map<string, IndexedPtyEntry> | null = null
  let worktrees: Set<string> | null = null

  const readPaneOf = (): PtyPaneOf => {
    paneOf ??= capturePaneOf()
    return paneOf
  }

  const ensureIndex = (): ReadonlyMap<string, IndexedPtyEntry> => {
    if (byTabAndPaneKey) {
      return byTabAndPaneKey
    }
    const index = new Map<string, IndexedPtyEntry>()
    let reader: PtyPaneOf | null = null
    let order = 0
    for (const pty of source.listAll()) {
      reader ??= readPaneOf()
      const recorded = reader(pty)
      if (recorded.tabId !== null && recorded.paneKey) {
        const key = tabPaneIndexKey(recorded.tabId, recorded.paneKey)
        if (!index.has(key)) {
          index.set(key, { order, pty })
        }
      }
      order += 1
    }
    byTabAndPaneKey = index
    return index
  }

  return {
    liveWorktrees() {
      if (!worktrees) {
        worktrees = new Set()
        for (const pty of source.listAll()) {
          worktrees.add(pty.worktreeId)
        }
      }
      return worktrees
    },
    invalidate() {
      paneOf = null
      byTabAndPaneKey = null
      worktrees = null
    },
    findPty(worktreeId, tab, options = {}) {
      const matches = (pty: RuntimePtyWorktreeRecord | undefined) =>
        pty &&
        pty.worktreeId === worktreeId &&
        (!tab.incarnationId || tab.incarnationId === pty.incarnationId)
          ? pty
          : null
      const snapshotPtyId = tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] ?? null
      if (snapshotPtyId) {
        const pty = matches(source.getById(snapshotPtyId))
        if (!pty) {
          return null
        }
        const paneKey = getPaneKey(tab)
        const recorded = readPaneOf()(pty)
        // Persisted PTY ids can collide after restart; require matching spawn-time pane identity before exposing them.
        if (recorded.tabId === tab.parentTabId && recorded.paneKey === paneKey) {
          return pty
        }
        if (
          options.allowWorktreeOnlyMatch === true &&
          recorded.tabId === null &&
          recorded.paneKey === null
        ) {
          return pty
        }
        return null
      }
      const index = ensureIndex()
      const primary = index.get(
        tabPaneIndexKey(tab.parentTabId, `${tab.parentTabId}:${tab.leafId}`)
      )
      if (tab.leafId !== `pane:${FIRST_PANE_ID}`) {
        return matches(primary?.pty)
      }
      const legacy = index.get(
        tabPaneIndexKey(tab.parentTabId, `${tab.parentTabId}:${FIRST_PANE_ID}`)
      )
      if (!primary) {
        return matches(legacy?.pty)
      }
      if (!legacy) {
        return matches(primary.pty)
      }
      return matches(primary.order <= legacy.order ? primary.pty : legacy.pty)
    }
  }
}
