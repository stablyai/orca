import { isWorktreeSelectorGitNotFoundData } from '../../../../../../../shared/worktree/catalog/worktree-scan-failure'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { WorkspaceSelectorGitNotFoundError } from '../../../../../workspaces/catalog/missing-git-selector-error'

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

export function retryWorkspaceGoneError(
  retryOf: string,
  worktree?: string,
  options?: { effectsApplied?: boolean }
): OrchestrationError {
  const effectsApplied = options?.effectsApplied ?? false
  const suffix = effectsApplied ? '' : ' Nothing was started; no effects were applied.'
  const message = worktree
    ? `The workspace Dispatch ${retryOf}'s worker ran in (${worktree}) no longer exists; pass --worktree to choose where to start the retry.${suffix}`
    : `Dispatch ${retryOf} has no recorded workspace to reuse; pass --worktree to choose where to start the retry.${suffix}`
  return new OrchestrationError('worker_workspace_gone', message, {
    effectsApplied,
    retryOf,
    ...(worktree ? { flag: '--worktree', value: worktree } : {})
  })
}

export function retryRemoteHostMismatchError(
  retryOf: string,
  serverName: string
): OrchestrationError {
  return new OrchestrationError(
    'invalid_argument',
    `Dispatch ${retryOf} ran on '${serverName}'; retry with --on '${serverName}' or pass --worktree. Nothing was started; no effects were applied.`,
    { effectsApplied: false, retryOf, server: serverName }
  )
}

/** Turns a remote server's worktree miss into a missing-retry-workspace error when `--worktree` was inherited. */
export function translateRemoteRetryWorkspaceError(
  error: unknown,
  params: {
    inheritedWorktree?: boolean
    retryOf?: string
    worktree?: string
    effectsApplied?: boolean
  }
): unknown {
  if (
    !params.inheritedWorktree ||
    !params.retryOf ||
    !(error instanceof Error) ||
    !('code' in error)
  ) {
    return error
  }
  if (error.code === 'worktree_not_found_on_server') {
    return retryWorkspaceGoneError(params.retryOf, params.worktree, {
      effectsApplied: params.effectsApplied
    })
  }
  if (error.code !== 'selector_not_found') {
    return error
  }
  const data = 'data' in error && error.data && typeof error.data === 'object' ? error.data : null
  if (data && isWorktreeSelectorGitNotFoundData(data)) {
    // A failed Git scan does not prove the retried workspace is gone; preserve Git guidance with retry context.
    const effectsApplied = params.effectsApplied ?? false
    const baseMessage = error.message.replace(
      / Nothing was started; no effects were applied\.$/,
      ''
    )
    const retryContext = baseMessage.includes(`Dispatch ${params.retryOf}`)
      ? ''
      : params.worktree
        ? ` Cannot resolve Dispatch ${params.retryOf}'s workspace (${params.worktree}).`
        : ` Cannot resolve Dispatch ${params.retryOf}'s workspace.`
    const suffix = effectsApplied ? '' : ' Nothing was started; no effects were applied.'
    return new OrchestrationError('selector_not_found', `${baseMessage}${retryContext}${suffix}`, {
      ...data,
      effectsApplied,
      retryOf: params.retryOf,
      ...(params.worktree ? { flag: '--worktree', value: params.worktree } : {})
    })
  }
  const flag = data && 'flag' in data ? data.flag : undefined
  if (
    flag === '--worktree' ||
    (flag === undefined && params.worktree && error.message.includes(params.worktree))
  ) {
    return retryWorkspaceGoneError(params.retryOf, params.worktree, {
      effectsApplied: params.effectsApplied
    })
  }
  return error
}

/** Translates a failed lookup of the caller's own worktree when creating a child or top-level worktree. */
export function translateCreationParentWorktreeError(
  error: unknown,
  requestedWorktree: string
): unknown {
  if (error instanceof WorkspaceSelectorGitNotFoundError) {
    return new OrchestrationError(
      error.code,
      `${error.message} Cannot resolve the dispatching terminal's workspace for --worktree ${requestedWorktree}. Nothing was started; no effects were applied.`,
      { ...error.data, effectsApplied: false }
    )
  }
  if (error instanceof Error && error.message === 'selector_not_found') {
    return new OrchestrationError(
      'invalid_argument',
      `The dispatching terminal's workspace could not be resolved to a git worktree Orca manages, which --worktree ${requestedWorktree} needs; run from one, or pass --worktree new-top-level --repo <selector>.`
    )
  }
  return error
}

/** Runs before the start is accepted, so a bare not-found names its flag and says nothing started. */
export async function refuseUnmatchedWorkerSelector<T>(
  label: WorkerStartSelectorLabel,
  resolve: () => Promise<T>
): Promise<T> {
  try {
    return await resolve()
  } catch (error) {
    if (error instanceof WorkspaceSelectorGitNotFoundError) {
      const { flag, value, retryOf } = label
      const retryContext = retryOf
        ? ` Cannot resolve Dispatch ${retryOf}'s workspace (${value}).`
        : ''
      throw new OrchestrationError(
        error.code,
        `${error.message}${retryContext} Nothing was started; no effects were applied.`,
        {
          ...error.data,
          effectsApplied: false,
          flag,
          value,
          ...(retryOf ? { retryOf } : {})
        }
      )
    }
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
