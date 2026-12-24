import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { remoteServerName } from '../../../../../orchestration/federation/remote-owned/remote-owned-reads'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  createPendingWorkerLaunchReceipt,
  formatDroppedInheritedLaunchWarning,
  joinWorkerStartWarnings,
  parseRecordedWorkerLaunchOptions,
  resolveFederatedWorkerLaunchPreferences,
  type OrchestrationWorkerLaunchReceipt,
  type RecordedWorkerLaunchOptions
} from './launch/worker-launch-preferences'
import {
  retryRemoteHostMismatchError,
  retryWorkspaceGoneError,
  translateRemoteRetryWorkspaceError
} from './worker-start-selector-refusal'
import { prepareRemoteOwnedBotLaunchFallback } from './worker-bot-launch-defaults'
import type { WorkerStartInheritedLaunchPreferences, WorkerStartInput } from './worker-start-input'

type RetryLaunchRuntime = Partial<
  Pick<OrcaRuntimeService, 'resolveOrchestrationAgentLauncher' | 'resolveOrchestrationWorkerServer'>
>

const REMOTE_LAUNCH_PREFERENCE_MESSAGE =
  /launch-time model selection|only supports --model and --effort in Chat mode|needs a provider\/id model|does not support effort|requested launch preferences|^--effort requires --model\.$/

type InheritedRetryFields = Pick<
  WorkerStartInput,
  'inheritedLaunchPreferences' | 'inheritedWorktree'
>
type RetryWorkerInput = Pick<
  WorkerStartInput,
  'on' | 'worktree' | 'retryOf' | 'terminal' | 'agent' | 'model' | 'effort'
> &
  InheritedRetryFields
type RemoteOwnedLaunchInput = Pick<
  WorkerStartInput,
  | 'agent'
  | 'model'
  | 'effort'
  | 'worktree'
  | 'inheritedLaunchPreferences'
  | 'botWorkerLaunchFallback'
>

/** Rehydrates `--worktree`, `--agent`, `--model`, and `--effort` from a retried Dispatch when `--terminal` is absent. */
export async function withRetryWorkerLaunchDefaults<T extends RetryWorkerInput>(
  runtime: RetryLaunchRuntime,
  db: OrchestrationDb,
  taskId: string | undefined,
  params: T
): Promise<T & InheritedRetryFields> {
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
    const inherited =
      params.worktree === undefined
        ? await inheritRemoteRetryWorktree(runtime, params.retryOf, params.on, {
            environmentId: remotePrior.environment_id,
            worktreeId: remotePrior.worktree_id,
            recordedName: getRemoteRunLink(db, remotePrior.conversation_id)?.server_name,
            peerResolvesMissing: true
          })
        : {}
    if (agent === params.agent && inherited.worktree === undefined) {
      return params
    }
    return { ...params, ...(agent !== undefined ? { agent } : {}), ...inherited }
  }
  if (taskId !== undefined && priorContext.task_id !== taskId) {
    return params
  }
  const priorWorker = db.getWorkerDispatch(params.retryOf)
  if (!priorWorker) {
    if (params.worktree === undefined && !params.on) {
      throw retryWorkspaceGoneError(params.retryOf)
    }
    return params
  }
  const prior = parseRecordedWorkerLaunchOptions(priorWorker.start_options)
  const federatedPrior = db.getFederatedDispatch(params.retryOf)
  let inherited: { worktree?: string; inheritedWorktree?: true } = {}
  if (params.worktree === undefined) {
    if (federatedPrior) {
      inherited = await inheritRemoteRetryWorktree(runtime, params.retryOf, params.on, {
        environmentId: federatedPrior.environment_id,
        worktreeId: federatedPrior.remote_worktree_id ?? priorWorker.worktree_id,
        recordedName: federatedPrior.environment_name
      })
    } else if (!params.on) {
      const priorWorktreeId = priorWorker.worktree_id ?? prior.resolvedWorktreeId
      if (!priorWorktreeId) {
        throw retryWorkspaceGoneError(params.retryOf)
      }
      inherited = { worktree: `id:${priorWorktreeId}`, inheritedWorktree: true }
    }
  }
  const agent = params.agent ?? prior.agent
  const sameAgent = matchesRetriedAgent(runtime, Boolean(params.on), agent, prior)
  const callerSpecifiedPreferences = params.model !== undefined || params.effort !== undefined
  const inheritPreferences =
    !callerSpecifiedPreferences && sameAgent && Boolean(prior.model || prior.effort)
  if (agent === params.agent && !inheritPreferences && inherited.worktree === undefined) {
    return params
  }
  return {
    ...params,
    ...inherited,
    ...(agent !== undefined ? { agent } : {}),
    ...(inheritPreferences && prior.model !== undefined ? { model: prior.model } : {}),
    ...(inheritPreferences && prior.effort !== undefined ? { effort: prior.effort } : {}),
    ...(inheritPreferences ? { inheritedLaunchPreferences: true } : {})
  }
}

export async function prepareRemoteOwnedRetryLaunch<T extends RemoteOwnedLaunchInput>(
  params: T,
  serverName: string,
  supportsCapability: (capability: string) => Promise<boolean>
): Promise<{ params: T; warning?: string }> {
  if (!params.model && !params.effort) {
    return params.botWorkerLaunchFallback
      ? prepareRemoteOwnedBotLaunchFallback(params, serverName, supportsCapability)
      : { params }
  }
  const capabilities = (await supportsCapability(
    ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
  ))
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
  inherited?: WorkerStartInheritedLaunchPreferences
  retryWorktree?: {
    inheritedWorktree?: boolean
    retryOf?: string
    worktree?: string
    effectsApplied?: boolean
  }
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
    const droppedWarning = formatDroppedInheritedLaunchWarning(args, error.message, args.inherited)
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

async function inheritRemoteRetryWorktree(
  runtime: RetryLaunchRuntime,
  retryOf: string,
  on: string | undefined,
  prior: {
    environmentId: string
    worktreeId: string | null
    recordedName?: string | null
    peerResolvesMissing?: boolean
  }
): Promise<{ worktree?: string; inheritedWorktree?: true }> {
  if (!on) {
    const serverName = hasServerResolver(runtime)
      ? await remoteServerName(runtime, prior.environmentId, prior.recordedName)
      : (prior.recordedName ?? prior.environmentId)
    throw retryRemoteHostMismatchError(retryOf, serverName)
  }
  const targetServer = await runtime.resolveOrchestrationWorkerServer?.(on)
  if (targetServer?.environmentId !== prior.environmentId) {
    return {}
  }
  if (prior.worktreeId) {
    return { worktree: `id:${prior.worktreeId}`, inheritedWorktree: true }
  }
  if (!prior.peerResolvesMissing) {
    throw retryWorkspaceGoneError(retryOf)
  }
  return {}
}

const hasServerResolver = (
  runtime: RetryLaunchRuntime
): runtime is Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer'> =>
  typeof runtime.resolveOrchestrationWorkerServer === 'function'

function resolveLauncher(runtime: RetryLaunchRuntime, selector: string): string | undefined {
  try {
    return isTuiAgent(selector) ? selector : runtime.resolveOrchestrationAgentLauncher?.(selector)
  } catch {
    return undefined
  }
}
