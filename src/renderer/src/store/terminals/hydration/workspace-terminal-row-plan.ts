import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  collectReleasedLeafIds,
  hydrateWorkspaceTerminalRows
} from './terminal-session-row-hydration'

export type WorkspaceTerminalRowPlan = {
  canonicalTabIdBySubsumedTabId: Map<string, string>
  reconnectPtyIdByRetainedTabId: Map<string, string>
  releasedPtyIdsByTabId: Map<string, Set<string>>
  sleepingAgentSessionsByPaneKey: Record<string, SleepingAgentSessionRecord>
  tabsByWorktree: Record<string, TerminalTab[]>
  validTabIds: Set<string>
}

export function buildWorkspaceTerminalRowPlan(
  session: WorkspaceSessionState,
  validWorktreeIds: ReadonlySet<string>,
  options: {
    /** Rows whose saved title is live, so restore's agent-title reset skips them. */
    liveTitleTabIds?: Pick<ReadonlySet<string>, 'has'>
    /** Workspaces whose rows a paired server's session saved. */
    serverSavedKeys?: ReadonlySet<string>
  } = {}
): WorkspaceTerminalRowPlan {
  const worktreeEntries: [string, TerminalTab[]][] = []
  const validTabIds = new Set<string>()
  const droppedTabIds = new Set<string>()
  const legacyLengths = new Set<number>()
  const releasedPtyIdsByTabId = new Map<string, Set<string>>()
  const reconnectPtyIdByRetainedTabId = new Map<string, string>()
  const canonicalTabIdBySubsumedTabId = new Map<string, string>()
  for (const [worktreeId, tabs] of Object.entries(session.tabsByWorktree)) {
    if (!validWorktreeIds.has(worktreeId)) {
      continue
    }
    const hydration = hydrateWorkspaceTerminalRows(
      session,
      worktreeId,
      tabs,
      options.liveTitleTabIds
    )
    if (hydration.rows.length > 0 || tabs.length === 0) {
      worktreeEntries.push([
        worktreeId,
        options.serverSavedKeys?.has(worktreeId)
          ? hydration.rows.map((row) => ({ ...row, restoredFromSession: 'server' }))
          : hydration.rows
      ])
    }
    for (const tab of hydration.rows) {
      validTabIds.add(tab.id)
    }
    for (const [id, ptyIds] of hydration.releasedPtyIdsByTabId) {
      releasedPtyIdsByTabId.set(id, ptyIds)
    }
    for (const [id, ptyId] of hydration.reconnectPtyIdByRetainedTabId) {
      reconnectPtyIdByRetainedTabId.set(id, ptyId)
    }
    for (const [id, owner] of hydration.canonicalTabIdBySubsumedTabId) {
      canonicalTabIdBySubsumedTabId.set(id, owner)
    }
    // Dropped rows skip retirement, which normally clears their sleeping records.
    for (const id of hydration.subsumedTabIds) {
      droppedTabIds.add(id)
    }
    for (const id of hydration.invalidTabIds) {
      legacyLengths.add(id.length)
      droppedTabIds.add(id)
    }
  }

  const tabsByWorktree = Object.fromEntries(worktreeEntries)
  // Released leaves transferred to canonical rows and must not retain a duplicate sleeping owner.
  const releasedPaneKeys = new Set<string>(
    [...releasedPtyIdsByTabId].flatMap(([tabId, releasedPtyIds]) =>
      collectReleasedLeafIds(session.terminalLayoutsByTabId[tabId], releasedPtyIds)
        .filter(isTerminalLeafId)
        .map((leafId) => makePaneKey(tabId, leafId))
    )
  )
  const sleepingAgentSessionsByPaneKey = Object.fromEntries(
    Object.entries(session.sleepingAgentSessionsByPaneKey ?? {}).filter(([paneKey, record]) => {
      if (
        !validWorktreeIds.has(record.worktreeId) ||
        (releasedPaneKeys.size > 0 && releasedPaneKeys.has(paneKey))
      ) {
        return false
      }
      if (droppedTabIds.size === 0) {
        return true
      }
      return (
        (record.tabId === undefined || !droppedTabIds.has(record.tabId)) &&
        !belongsToDroppedTab(paneKey, droppedTabIds, legacyLengths)
      )
    })
  )

  return {
    canonicalTabIdBySubsumedTabId,
    reconnectPtyIdByRetainedTabId,
    releasedPtyIdsByTabId,
    sleepingAgentSessionsByPaneKey,
    tabsByWorktree,
    validTabIds
  }
}

function belongsToDroppedTab(
  paneKey: string,
  dropped: ReadonlySet<string>,
  legacyLengths: ReadonlySet<number>
): boolean {
  // Only legacy mirror IDs can span multiple separators.
  const first = paneKey.indexOf(':')
  for (let end = first; end !== -1; end = paneKey.indexOf(':', end + 1)) {
    if ((end === first || legacyLengths.has(end)) && dropped.has(paneKey.slice(0, end))) {
      return true
    }
    if (legacyLengths.size === 0) {
      break
    }
  }
  return false
}
