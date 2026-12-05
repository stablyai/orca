import { OrchestrationError } from '../../../../../orchestration/orchestration-error'

/** The worker-start flag whose value named nothing. */
export type WorkerStartFlag = '--worktree' | '--repo' | '--terminal' | '--from'

export type WorkerStartSelectorLabel = {
  flag: WorkerStartFlag
  value: string
  /** What the value should have named, when the flag's own noun would mislead. */
  subject?: string
  /** Set when the workspace selector was inherited from `--retry-of`. */
  retryOf?: string
}

const SUBJECTS: Record<WorkerStartFlag, string> = {
  '--worktree': 'workspace',
  '--repo': 'repo',
  '--terminal': 'terminal',
  '--from': 'terminal'
}

export function retryWorkspaceGoneError(retryOf: string, worktree?: string): OrchestrationError {
  const detail = worktree ? ` (${worktree})` : ''
  return new OrchestrationError(
    'worker_workspace_gone',
    `The workspace Dispatch ${retryOf}'s worker ran in${detail} no longer exists; pass --worktree to choose where to start the retry. Nothing was started; no effects were applied.`,
    {
      effectsApplied: false,
      retryOf,
      ...(worktree ? { flag: '--worktree', value: worktree } : {})
    }
  )
}

/** Turns a remote server's worktree selector_not_found into a missing-retry-workspace error when `--worktree` was inherited. */
export function translateRemoteRetryWorkspaceError(
  error: unknown,
  params: { inheritedWorktree?: boolean; retryOf?: string; worktree?: string }
): unknown {
  if (
    !params.inheritedWorktree ||
    !params.retryOf ||
    !(error instanceof Error) ||
    !('code' in error) ||
    error.code !== 'selector_not_found'
  ) {
    return error
  }
  const data = 'data' in error && error.data && typeof error.data === 'object' ? error.data : null
  const flag = data && 'flag' in data ? data.flag : undefined
  if (flag !== undefined && flag !== '--worktree') {
    return error
  }
  return retryWorkspaceGoneError(params.retryOf, params.worktree)
}

/** Runs before the start is accepted, so a bare not-found names its flag and says nothing started. */
export async function refuseUnmatchedWorkerSelector<T>(
  label: WorkerStartSelectorLabel,
  resolve: () => Promise<T>
): Promise<T> {
  try {
    return await resolve()
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'selector_not_found') {
      throw error
    }
    if (label.retryOf) {
      throw retryWorkspaceGoneError(label.retryOf, label.value)
    }
    const { flag, value, subject = SUBJECTS[flag] } = label
    throw new OrchestrationError(
      'selector_not_found',
      `No ${subject} matches ${flag} ${value}. Nothing was started; no effects were applied.`,
      { effectsApplied: false, flag, value }
    )
  }
}

/** The flag that named the worker's workspace or repo; --terminal or --retry-of supplies it when --worktree is absent. */
export function workerStartTargetLabel(args: {
  createsWorktree: boolean
  requestedWorktree: string
  worktree?: string
  repo?: string
  terminal?: string
  retryOf?: string
  inheritedWorktree?: boolean
}): WorkerStartSelectorLabel {
  const { requestedWorktree: value, repo, terminal, retryOf, inheritedWorktree } = args
  if (args.createsWorktree) {
    return repo
      ? { flag: '--repo', value: repo }
      : { flag: '--worktree', value, subject: "repo for the caller's workspace" }
  }
  if (inheritedWorktree && retryOf) {
    return { flag: '--worktree', value, retryOf }
  }
  return args.worktree || !terminal
    ? { flag: '--worktree', value }
    : { flag: '--terminal', value: terminal, subject: 'workspace for the terminal' }
}
