import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  TEAMMATE_HOMES_SESSION_PARTITION,
  isTeammateHomesSessionPartition
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { TerminalLayoutSnapshot } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { PtyList } from '../records/runtime-terminal-state-records'
import { listSleepWorkspaceId } from './worktree-terminal-sleep-key'

type SessionStore = {
  getWorkspaceSession?: (hostId: string) => WorkspaceSessionState | null | undefined
  getWorkspaceSessionHostIds?: () => readonly string[]
  getAllWorkspaceSessionPartitionIds?: () => readonly string[]
}

/** The tab one of a list's saved layouts binds a terminal to. Main's surface index reads only
 *  execution-host partitions, so a teammate's tab — saved in the teammates' partition — never
 *  reaches it: read the layout a reader outside main's index cannot. */
export function savedTabOfPty(
  store: SessionStore | null | undefined,
  worktreeId: string,
  ptyId: string,
  list: PtyList = 'host'
): string | null {
  if (!store?.getWorkspaceSession) {
    return null
  }
  const listWorkspaceId = listSleepWorkspaceId(worktreeId, list)
  for (const partitionId of partitionsToList(store, list)) {
    const session = store.getWorkspaceSession(partitionId)
    if (!session) {
      continue
    }
    for (const [tabId, layout] of Object.entries(session.terminalLayoutsByTabId ?? {})) {
      if (tabHoldsPty(session, listWorkspaceId, tabId, layout, ptyId)) {
        return tabId
      }
    }
    // A tab restored as a row before pane layouts existed has no layout entry, so the loop above
    // never names it; its row still holds the PTY, and a pinned row must keep that terminal running.
    const row = (session.tabsByWorktree[listWorkspaceId] ?? []).find((tab) => tab.ptyId === ptyId)
    if (row) {
      return row.id
    }
  }
  return null
}

function tabHoldsPty(
  session: WorkspaceSessionState,
  listWorkspaceId: string,
  tabId: string,
  layout: TerminalLayoutSnapshot,
  ptyId: string
): boolean {
  const leafIds = collectLayoutLeafIdsInOrder(layout.root)
  for (const leafId of leafIds) {
    if (layout.ptyIdsByLeafId?.[leafId] === ptyId) {
      return true
    }
  }
  return (session.tabsByWorktree[listWorkspaceId] ?? []).some(
    (tab) => tab.id === tabId && tab.ptyId === ptyId
  )
}

/** Terminal tabs the workspace pins, read from every partition that lists it. A stop that targets
 *  the whole workspace must leave these running unless teardown is giving the workspace up. */
export function collectPinnedTerminalTabIds(
  store: SessionStore | null | undefined,
  worktreeId: string,
  list: PtyList = 'host'
): Set<string> {
  const pinned = new Set<string>()
  if (!store?.getWorkspaceSession) {
    return pinned
  }
  // A teammate's list's rows are saved under their own workspace (`person:`) in the teammates'
  // partition, which `getWorkspaceSessionHostIds` leaves out: read it by its own key.
  const listWorkspaceId = listSleepWorkspaceId(worktreeId, list)
  for (const hostId of partitionsToList(store, list)) {
    if (list !== 'host' && !isTeammateHomesSessionPartition(hostId)) {
      continue
    }
    const session = store.getWorkspaceSession(hostId)
    if (!session) {
      continue
    }
    for (const tab of session.tabsByWorktree[listWorkspaceId] ?? []) {
      if (tab.isPinned) {
        pinned.add(tab.id)
      }
    }
    for (const tab of session.unifiedTabs?.[listWorkspaceId] ?? []) {
      if (tab.isPinned) {
        pinned.add(tab.id)
      }
    }
  }
  return pinned
}

/** The partitions a list's rows can be in: the teammates' one alone for a teammate's list, else
 *  every execution host's. */
function partitionsToList(store: SessionStore, list: PtyList): readonly string[] {
  if (list !== 'host') {
    return [TEAMMATE_HOMES_SESSION_PARTITION]
  }
  return store.getAllWorkspaceSessionPartitionIds?.() ?? store.getWorkspaceSessionHostIds?.() ?? []
}
