import { ARTIFACT_CLI_REQUEST_TIMEOUT_MS } from '../../../shared/artifacts/artifacts'
import {
  WORKTREE_CREATE_TIMEOUT_MS,
  WORKTREE_SET_TIMEOUT_MS
} from '../../../shared/worktree/creation/worktree-create-timeout'

export function isWaitingCheck(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'wait' in params &&
    (params as { wait: unknown }).wait === true
  )
}

export function getTimeoutMsParam(params: unknown): unknown {
  if (typeof params !== 'object' || params === null || !('timeoutMs' in params)) {
    return undefined
  }
  return (params as { timeoutMs?: unknown }).timeoutMs
}

/** The desktop may wait once on an artifact API rate limit before replaying, so allow for it. */
export function artifactMethodTimeoutMs(method: string): number {
  return method.startsWith('artifacts.') ? ARTIFACT_CLI_REQUEST_TIMEOUT_MS : 0
}

/** Worktree creation and metadata writes over WSL2/SSH can exceed 60s under load. */
export function workspaceMutationTimeoutMs(method: string, params: unknown): number {
  if (method === 'worktree.create') {
    return WORKTREE_CREATE_TIMEOUT_MS
  }
  if (
    (method === 'agent.launch' || method === 'agent.launchReplay') &&
    isCreateWorktreeLaunch(params)
  ) {
    return WORKTREE_CREATE_TIMEOUT_MS
  }
  if (method === 'worktree.set') {
    return WORKTREE_SET_TIMEOUT_MS
  }
  return 0
}

function isCreateWorktreeLaunch(params: unknown): boolean {
  if (typeof params !== 'object' || params === null || !('target' in params)) {
    return false
  }
  const { target } = params
  return (
    typeof target === 'object' &&
    target !== null &&
    'kind' in target &&
    target.kind === 'create-worktree'
  )
}
