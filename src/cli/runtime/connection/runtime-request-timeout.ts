import { ARTIFACT_CLI_REQUEST_TIMEOUT_MS } from '../../../shared/artifacts/artifacts'
import {
  WORKTREE_CREATE_TIMEOUT_MS,
  WORKTREE_SET_TIMEOUT_MS
} from '../../../shared/worktree/creation/worktree-create-timeout'
import {
  isWorkerStartTimeoutWithinTimerLimit,
  resolveWorkerStartClientTimeoutMs,
  resolveWorkerStartWaitMs,
  WORKER_START_TIMEOUT_TOO_LARGE_MESSAGE,
  type WorkerStartWaitOptions
} from '../../../shared/orchestration/orchestration-timing-budgets'
import { RuntimeClientError } from './types'

const LONG_POLL_CLIENT_GRACE_MS = 10_000

/** Give server-side waits time to finish before the client transport times out. */
export function resolveRuntimeMethodTimeoutMs(
  method: string,
  params: unknown,
  requestTimeoutMs: number
): number {
  if (method === 'orchestration.workerStart') {
    const options = workerStartWaitOptions(params)
    if (!isWorkerStartTimeoutWithinTimerLimit(options)) {
      throw new RuntimeClientError('invalid_argument', WORKER_START_TIMEOUT_TOO_LARGE_MESSAGE)
    }
    return Math.max(
      resolveWorkerStartClientTimeoutMs(resolveWorkerStartWaitMs(options)),
      requestTimeoutMs
    )
  }
  if (method === 'orchestration.send') {
    return Math.max(resolveWorkerStartClientTimeoutMs(), requestTimeoutMs)
  }
  if ((method === 'orchestration.check' && isWaitingCheck(params)) || method === 'terminal.wait') {
    const inner = Number(getTimeoutMsParam(params))
    if (Number.isFinite(inner) && inner > 0) {
      return Math.max(inner + LONG_POLL_CLIENT_GRACE_MS, requestTimeoutMs)
    }
  }
  return Math.max(
    artifactMethodTimeoutMs(method),
    workspaceMutationTimeoutMs(method, params),
    requestTimeoutMs
  )
}

export function isWaitingCheck(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'wait' in params &&
    (params as { wait: unknown }).wait === true
  )
}

function workerStartWaitOptions(params: unknown): WorkerStartWaitOptions {
  const field = (key: string): unknown =>
    typeof params === 'object' && params !== null ? Reflect.get(params, key) : undefined
  const ms = (key: string) => {
    const value = field(key)
    return value === undefined ? undefined : Number(value)
  }
  const text = (key: string) => {
    const value = field(key)
    return typeof value === 'string' ? value : undefined
  }
  return {
    timeoutMs: ms('timeoutMs'),
    setupTimeoutMs: ms('setupTimeoutMs'),
    worktree: text('worktree'),
    setup: text('setup')
  }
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
