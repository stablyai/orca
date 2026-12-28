import type { AppState } from '@/store/types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { runtimeEnvironmentIdUnlessTwin } from './resolve-owner'
import { getResolvedExecutionHostIdForWorktree } from './resolved-worktree-execution-host'

/** The host the ownership snapshot names the workspace under; a direct SSH one has no environment. */
export function windowHostId(state: AppState, worktreeId: string): ExecutionHostId | null {
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  return (
    getResolvedExecutionHostIdForWorktree(state, worktreeId) ??
    (environmentId ? toRuntimeExecutionHostId(environmentId) : null)
  )
}
