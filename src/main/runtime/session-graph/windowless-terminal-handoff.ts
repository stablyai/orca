import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { isDirectSshReconnectTarget } from '../../ssh/host-server/ssh-host-server-status'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'

export type WindowlessTerminalHandoffHost = {
  getStore(): RuntimeStore | null
  readonly ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  tabIdOf(pty: RuntimePtyWorktreeRecord): string | null
  sessionHostOf(worktreeId: string): WorkspaceSessionPartitionId
}

/** Saves terminals that ran without a window, so the desktop window attaching now restores them. */
export function saveWindowlessTerminals(host: WindowlessTerminalHandoffHost): void {
  const store = host.getStore()
  if (!store?.getWorkspaceSession || !store.parts?.sessionSnapshots?.setWorkspaceSession) {
    return
  }
  const partitions = new Map<
    WorkspaceSessionPartitionId,
    {
      session: WorkspaceSessionState
      ptys: { pty: RuntimePtyWorktreeRecord; tabId: string }[]
    }
  >()
  for (const pty of host.ptys.values()) {
    const tabId = pty.connected ? host.tabIdOf(pty) : null
    if (!pty.connected || !tabId) {
      continue
    }
    const hostId = host.sessionHostOf(pty.worktreeId)
    const session = store.getWorkspaceSession(hostId)
    const tab = session.tabsByWorktree[pty.worktreeId]?.find((candidate) => candidate.id === tabId)
    if (!tab) {
      continue
    }
    const layoutPtyIds = Object.values(session.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {})
    if (tab.ptyId !== pty.ptyId && !layoutPtyIds.includes(pty.ptyId)) {
      continue
    }
    const partition = partitions.get(hostId) ?? { session, ptys: [] }
    partition.ptys.push({ pty, tabId })
    partitions.set(hostId, partition)
  }

  const sshTargetsById = new Map(
    (store.getSshTargets?.() ?? []).map((target) => [target.id, target])
  )
  for (const [hostId, { session, ptys }] of partitions) {
    // Hand windowless SSH PTYs to desktop through their SSH partition, never the local session.
    const activeWorktreeIdsOnShutdown = [
      ...new Set([
        ...(session.activeWorktreeIdsOnShutdown ?? []),
        ...ptys.map(({ pty }) => pty.worktreeId)
      ])
    ]
    const activeConnectionIdsAtShutdown = [
      ...new Set([
        ...(session.activeConnectionIdsAtShutdown ?? []),
        ...ptys
          .map(({ pty }) => pty.connectionId)
          .filter((connectionId): connectionId is string => connectionId !== null)
      ])
    ].filter((id) => isDirectSshReconnectTarget(id, sshTargetsById.get(id)))
    const remoteSessionIdsByTabId = { ...session.remoteSessionIdsByTabId }
    for (const { pty, tabId } of ptys) {
      if (pty.connectionId && tabId) {
        remoteSessionIdsByTabId[tabId] = pty.ptyId
      }
    }

    const { activeConnectionIdsAtShutdown: _prevConnections, ...baseSession } = session
    store.parts.sessionSnapshots.setWorkspaceSession(
      {
        ...baseSession,
        activeWorktreeIdsOnShutdown,
        ...(activeConnectionIdsAtShutdown.length > 0 ? { activeConnectionIdsAtShutdown } : {}),
        ...(Object.keys(remoteSessionIdsByTabId).length > 0 ? { remoteSessionIdsByTabId } : {})
      },
      hostId
    )
  }
}

export function connectedPtyIdsIn(
  ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  worktreeId: string
): string[] {
  const ids: string[] = []
  for (const pty of ptys.values()) {
    if (pty.worktreeId === worktreeId && pty.connected) {
      ids.push(pty.ptyId)
    }
  }
  return ids
}
