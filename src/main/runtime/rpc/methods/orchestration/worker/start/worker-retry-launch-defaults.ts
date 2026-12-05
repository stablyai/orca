import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  createPendingWorkerLaunchReceipt,
  formatDroppedRetryLaunchWarning,
  joinWorkerStartWarnings,
  parseRecordedWorkerLaunchOptions,
  resolveFederatedWorkerLaunchPreferences,
  type OrchestrationWorkerLaunchReceipt,
  type RecordedWorkerLaunchOptions
} from './launch/worker-launch-preferences'
import {
  retryWorkspaceGoneError,
  translateRemoteRetryWorkspaceError
} from './worker-start-selector-refusal'

type RetryLaunchRuntime = Partial<
  Pick<OrcaRuntimeService, 'resolveOrchestrationAgentLauncher' | 'resolveOrchestrationWorkerServer'>
>

const REMOTE_LAUNCH_PREFERENCE_MESSAGE =
  /launch-time model selection|only supports --model and --effort in Chat mode|needs a provider\/id model|does not support effort|requested launch preferences|^--effort requires --model\.$/

/** Rehydrates `--worktree`, `--agent`, `--model`, and `--effort` from a retried Dispatch when `--terminal` is absent. */
export async function withRetryWorkerLaunchDefaults<
  T extends {
    on?: string
    worktree?: string
    retryOf?: string
    terminal?: string
    agent?: string
    model?: string
    effort?: string
    inheritedLaunchPreferences?: boolean
    inheritedWorktree?: boolean
  }
>(
  runtime: RetryLaunchRuntime,
  db: OrchestrationDb,
  taskId: string | undefined,
  params: T
): Promise<T & { inheritedLaunchPreferences?: boolean; inheritedWorktree?: boolean }> {
  if (!params.retryOf || params.terminal) {
    return params
  }
  const priorContext = db.getDispatchContextById(params.retryOf)
  if (!priorContext) {
    const remotePrior = getRemoteDispatch(db, params.retryOf)
    if (!remotePrior || (taskId !== undefined && remotePrior.task_id !== taskId)) {
      return params
    }
    const agent = params.agent ?? remotePrior.agent ?? undefined
    let worktree = params.worktree
    let inheritedWorktree = params.inheritedWorktree
    if (worktree === undefined && params.on && remotePrior.worktree_id) {
      const targetServer = await runtime.resolveOrchestrationWorkerServer?.(params.on)
      if (targetServer?.environmentId === remotePrior.environment_id) {
        worktree = worktreeIdSelector(remotePrior.worktree_id)
        inheritedWorktree = true
      }
    }
    if (agent === params.agent && worktree === params.worktree) {
      return params
    }
    return {
      ...params,
      ...(agent !== undefined ? { agent } : {}),
      ...(worktree !== undefined ? { worktree } : {}),
      ...(inheritedWorktree ? { inheritedWorktree: true } : {})
    }
  }
  if (taskId !== undefined && priorContext.task_id !== taskId) {
    return params
  }
  const priorWorker = db.getWorkerDispatch(params.retryOf)
  if (!priorWorker) {
    return params
  }
  const federatedPrior = db.getFederatedDispatch(params.retryOf)
  let worktree = params.worktree
  let inheritedWorktree = params.inheritedWorktree
  if (worktree === undefined) {
    if (params.on) {
      if (federatedPrior) {
        const priorWorktreeId = federatedPrior.remote_worktree_id ?? priorWorker.worktree_id
        if (priorWorktreeId) {
          const targetServer = await runtime.resolveOrchestrationWorkerServer?.(params.on)
          if (targetServer?.environmentId === federatedPrior.environment_id) {
            worktree = worktreeIdSelector(priorWorktreeId)
            inheritedWorktree = true
          }
        }
      }
    } else if (!federatedPrior) {
      const priorWorktreeId = readRecordedWorktreeId(db, params.retryOf, priorWorker)
      if (!priorWorktreeId) {
        throw retryWorkspaceGoneError(params.retryOf)
      }
      worktree = worktreeIdSelector(priorWorktreeId)
      inheritedWorktree = true
    }
  }
  const prior = parseRecordedWorkerLaunchOptions(priorWorker.start_options)
  const agent = params.agent ?? prior.agent
  const sameAgent = matchesRetriedAgent(runtime, Boolean(params.on), agent, prior)
  const callerSpecifiedPreferences = params.model !== undefined || params.effort !== undefined
  const inheritPreferences =
    !callerSpecifiedPreferences && sameAgent && Boolean(prior.model || prior.effort)
  if (agent === params.agent && !inheritPreferences && worktree === params.worktree) {
    return params
  }
  return {
    ...params,
    ...(worktree !== undefined ? { worktree } : {}),
    ...(inheritedWorktree ? { inheritedWorktree: true } : {}),
    ...(agent !== undefined ? { agent } : {}),
    ...(inheritPreferences && prior.model !== undefined ? { model: prior.model } : {}),
    ...(inheritPreferences && prior.effort !== undefined ? { effort: prior.effort } : {}),
    ...(inheritPreferences ? { inheritedLaunchPreferences: true } : {})
  }
}

export async function prepareRemoteOwnedRetryLaunch<
  T extends {
    agent?: string
    model?: string
    effort?: string
    worktree?: string
    inheritedLaunchPreferences?: boolean
  }
>(
  params: T,
  serverName: string,
  supportsLaunchPreferences: () => Promise<boolean>
): Promise<{ params: T; warning?: string }> {
  if (!params.model && !params.effort) {
    return { params }
  }
  const capabilities = (await supportsLaunchPreferences())
    ? [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY]
    : []
  const createsWorktree = params.worktree === 'new-top-level' || params.worktree === 'new-child'
  try {
    const plan = resolveFederatedWorkerLaunchPreferences({
      params,
      createsWorktree,
      capabilities,
      serverName
    })
    return {
      params: { ...params, model: plan.model, effort: plan.effort },
      ...(plan.warning ? { warning: plan.warning } : {})
    }
  } catch (error) {
    if (error instanceof OrchestrationError) {
      throw new OrchestrationError(error.code, error.message, { effectsApplied: false })
    }
    throw error
  }
}

export async function callRemoteStartWithRetryLaunchFallback<T>(args: {
  inherited?: boolean
  retryWorktree?: { inheritedWorktree?: boolean; retryOf?: string; worktree?: string }
  model?: string
  effort?: string
  requestedLaunch?: OrchestrationWorkerLaunchReceipt
  warning?: string
  onFallback?: (dropped: {
    warning: string
    requestedLaunch: OrchestrationWorkerLaunchReceipt
  }) => void
  send: (overrides: { model: string | undefined; effort: string | undefined }) => Promise<T>
}): Promise<{
  result: T
  requestedLaunch: OrchestrationWorkerLaunchReceipt
  warning?: string
  droppedWarning?: string
}> {
  const fallbackReceipt = args.requestedLaunch ?? createPendingWorkerLaunchReceipt({ agent: null })
  const send = async (overrides: { model: string | undefined; effort: string | undefined }) => {
    try {
      return await args.send(overrides)
    } catch (error) {
      throw args.retryWorktree
        ? translateRemoteRetryWorkspaceError(error, args.retryWorktree)
        : error
    }
  }
  try {
    return {
      result: await send({ model: args.model, effort: args.effort }),
      requestedLaunch: fallbackReceipt,
      warning: args.warning
    }
  } catch (error) {
    if (!args.inherited || (!args.model && !args.effort) || !isRemoteLaunchRefusal(error)) {
      throw error
    }
    const droppedWarning = formatDroppedRetryLaunchWarning(args, error.message)
    const nextLaunch = createPendingWorkerLaunchReceipt({ agent: fallbackReceipt.requested.agent })
    args.onFallback?.({ warning: droppedWarning, requestedLaunch: nextLaunch })
    return {
      result: await send({ model: undefined, effort: undefined }),
      requestedLaunch: nextLaunch,
      warning: droppedWarning,
      droppedWarning
    }
  }
}

export function withRemoteStartWarning<T>(answer: T, warning: string | undefined): T {
  if (!warning || !answer || typeof answer !== 'object') {
    return answer
  }
  const existing =
    'warning' in answer && typeof answer.warning === 'string' ? answer.warning : undefined
  const joined = joinWorkerStartWarnings(warning, existing)
  return joined ? { ...answer, warning: joined } : answer
}

function isRemoteLaunchRefusal(error: unknown): error is OrchestrationError {
  if (!(error instanceof OrchestrationError)) {
    return false
  }
  if (
    typeof error.data === 'object' &&
    error.data !== null &&
    'dispatchId' in error.data &&
    typeof error.data.dispatchId === 'string'
  ) {
    return false
  }
  return (
    error.code === 'capability_unsupported' ||
    (error.code === 'invalid_argument' && REMOTE_LAUNCH_PREFERENCE_MESSAGE.test(error.message))
  )
}

function matchesRetriedAgent(
  runtime: RetryLaunchRuntime,
  remoteServer: boolean,
  effectiveAgent: string | undefined,
  prior: RecordedWorkerLaunchOptions
): boolean {
  if (!effectiveAgent || !prior.agent) {
    return false
  }
  if (
    effectiveAgent === prior.agent ||
    (prior.requestedAgent !== undefined && effectiveAgent === prior.requestedAgent)
  ) {
    return true
  }
  if (remoteServer) {
    return false
  }
  const resolvedEffective = resolveLauncher(runtime, effectiveAgent)
  const resolvedPrior =
    resolveLauncher(runtime, prior.agent) ??
    (prior.requestedAgent ? resolveLauncher(runtime, prior.requestedAgent) : undefined)
  return resolvedEffective !== undefined && resolvedEffective === resolvedPrior
}

function resolveLauncher(runtime: RetryLaunchRuntime, selector: string): string | undefined {
  if (isTuiAgent(selector)) {
    return selector
  }
  try {
    return runtime.resolveOrchestrationAgentLauncher?.(selector)
  } catch {
    return undefined
  }
}

function worktreeIdSelector(worktreeId: string): string {
  return worktreeId.startsWith('id:') ? worktreeId : `id:${worktreeId}`
}

function readRecordedWorktreeId(
  db: OrchestrationDb,
  retryOf: string,
  priorWorker: { worktree_id: string | null; start_options: string }
): string | null {
  return (
    priorWorker.worktree_id ??
    readRecordedResolvedWorktreeId(priorWorker.start_options) ??
    db.getWorkerTerminalResourceByOwner(retryOf)?.worktree_id ??
    null
  )
}

function readRecordedResolvedWorktreeId(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed &&
      typeof parsed === 'object' &&
      'resolvedWorktreeId' in parsed &&
      typeof parsed.resolvedWorktreeId === 'string' &&
      parsed.resolvedWorktreeId.length > 0
    ) {
      return parsed.resolvedWorktreeId
    }
  } catch {
    // Malformed start_options falls through to other recorded workspace fields.
  }
  return null
}
