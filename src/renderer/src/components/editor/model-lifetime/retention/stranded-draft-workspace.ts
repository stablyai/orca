import type { AppState } from '@/store/types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { buildValidWorktreeIdsForSessionHydration } from '../../../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'

/** Where a stranded draft opens; 'wait' while its own workspace exists but cannot take it yet. */
type StrandedDraftWorkspace = NonNullable<ClosedUnsavedFile['workspace']> | 'active' | 'wait'

export function strandedDraftWorkspace(
  state: AppState,
  worktreeId: string,
  draft: Pick<PersistedOpenFile, 'runtimeEnvironmentId'>
): StrandedDraftWorkspace {
  const isFloating = isFloatingWorkspaceId(worktreeId)
  const environmentId = isFloating ? undefined : draft.runtimeEnvironmentId?.trim()
  const draftHostId = environmentId ? toRuntimeExecutionHostId(environmentId) : undefined
  if (!state.getKnownWorktreeById(worktreeId, draftHostId)) {
    // A catalog still loading, or a paired server's while it is away, proves no workspace gone.
    const mayExist =
      isFloating ||
      buildValidWorktreeIdsForSessionHydration(state, [worktreeId]).has(worktreeId) ||
      (environmentId !== undefined &&
        state.runtimeEnvironments.some(({ id }) => id === environmentId) &&
        !isRuntimeConnected(state, environmentId))
    return mayExist ? 'wait' : 'active'
  }
  const executionHostId = draftHostId ?? getResolvedExecutionHostIdForWorktree(state, worktreeId)
  const host = parseExecutionHostId(executionHostId)
  // Creating its file on a server that is not connected could start that server.
  if (!host || (host.kind === 'runtime' && !isRuntimeConnected(state, host.environmentId))) {
    return 'wait'
  }
  return { worktreeId, executionHostId: host.id }
}

function isRuntimeConnected(state: AppState, environmentId: string): boolean {
  return (
    runtimeHostConnectionStateForEntry(
      runtimeHostStatusEntry(state.runtimeStatusByEnvironmentId, environmentId)
    ) === 'connected'
  )
}
