import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  TEAMMATE_HOMES_SESSION_PARTITION,
  isTeammateHomesSessionPartition
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { PtyList } from '../records/runtime-terminal-state-records'
import { listSleepWorkspaceId } from './worktree-terminal-sleep-key'

type SessionStore = {
  getWorkspaceSession?: (hostId: string) => WorkspaceSessionState | null | undefined
  getWorkspaceSessionHostIds?: () => readonly string[]
  getAllWorkspaceSessionPartitionIds?: () => readonly string[]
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
