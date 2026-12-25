import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { parseAppSshPtyId } from '../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isOwnedSshTargetId } from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionSnapshot } from './workspace-session'

function isManagedOrcadConnectionState(state: SshConnectionState | undefined): boolean {
  return state?.managedServer?.kind === 'managed' || state?.managedServer?.kind === 'setting-up'
}

export function buildActiveConnectionIdsAtShutdown(
  snapshot: Pick<WorkspaceSessionSnapshot, 'sshConnectionStates'>,
  // Require precomputed session data (null means none) to avoid default full-catalog rescans during shutdown.
  remoteSessionIdsByTabId: WorkspaceSessionState['remoteSessionIdsByTabId'] | null
): WorkspaceSessionState['activeConnectionIdsAtShutdown'] {
  // Use Map iteration, not Object.entries; exclude runtime-owned targets and managed-orcad servers (#71865).
  const targetIds = new Set(
    Array.from(snapshot.sshConnectionStates.entries())
      .filter(
        ([targetId, state]) =>
          state.status === 'connected' &&
          !isOwnedSshTargetId(targetId) &&
          !isManagedOrcadConnectionState(state)
      )
      .map(([targetId]) => targetId)
  )

  // Durable PTY IDs retain reconnect targets through transient shutdown transport loss. Exclude explicit disconnect/auth-failed/unobserved/managed targets to honor offline intent and avoid credential loops; focus restore still works.
  for (const sessionId of Object.values(remoteSessionIdsByTabId ?? {})) {
    const connectionId = parseAppSshPtyId(sessionId)?.connectionId
    if (!connectionId || isOwnedSshTargetId(connectionId)) {
      continue
    }
    const state = snapshot.sshConnectionStates.get(connectionId)
    const status = state?.status
    if (
      status &&
      status !== 'disconnected' &&
      status !== 'auth-failed' &&
      !isManagedOrcadConnectionState(state)
    ) {
      targetIds.add(connectionId)
    }
  }

  return targetIds.size > 0 ? Array.from(targetIds) : undefined
}
