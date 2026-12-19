import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { workspaceSessionListsTerminalTab } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'

export function workspaceTabPartitionOwners(
  store: RuntimeStore | null,
  routedHostId: WorkspaceSessionPartitionId,
  worktreeId: string,
  tabId: string,
  options?: { requireExactTab?: true }
): WorkspaceSessionPartitionId[] {
  if (!store?.getWorkspaceSession) {
    return options?.requireExactTab ? [] : [routedHostId]
  }
  const holders = [
    ...new Set([routedHostId, ...(store.getWorkspaceSessionHostIds?.() ?? [])])
  ].filter((hostId) => {
    const session = store.getWorkspaceSession!(hostId)
    return session ? workspaceSessionListsTerminalTab(session, worktreeId, tabId) : false
  })
  return holders.length > 0 || options?.requireExactTab ? holders : [routedHostId]
}
