import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'

type ThreadHostState = Omit<WorktreeRuntimeOwnerState, 'settings'> & {
  settings: GlobalSettings | null
}

/** The machine a thread without a project starts on. */
export function projectlessThreadHostId(state: ThreadHostState): ExecutionHostId {
  return (
    normalizeDefaultWorktreeHostId(state.settings?.defaultWorktreeHostId) ??
    state.activeWorkspaceExecutionHostId ??
    getResolvedExecutionHostIdForWorktree(state, state.activeWorktreeId) ??
    LOCAL_EXECUTION_HOST_ID
  )
}
