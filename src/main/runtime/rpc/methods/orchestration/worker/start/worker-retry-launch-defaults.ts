import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { ANTIGRAVITY_EFFORT_LEVELS } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeOrchestrationPart } from '../../../../../orchestration/runtime-orchestration-part'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { remoteServerName } from '../../../../../orchestration/federation/remote-owned/remote-owned-reads'
import type { AgentWorkersPart } from '../../../../../orchestration/workers/agent-workers-part'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  parseRetriedWorkerLaunchOptions,
  type RecordedWorkerLaunchOptions
} from './launch/recorded-worker-launch-options'
import {
  createPendingWorkerLaunchReceipt,
  formatDroppedInheritedLaunchWarning,
  joinWorkerStartWarnings,
  resolveFederatedWorkerLaunchPreferences,
  type OrchestrationWorkerLaunchReceipt
} from './launch/worker-launch-preferences'
import {
  retryRemoteHostMismatchError,
  retryWorkspaceGoneError,
  translateRemoteRetryWorkspaceError
} from './worker-start-selector-refusal'

type RetryServerRuntime = {
  parts: { orchestration: Pick<RuntimeOrchestrationPart, 'resolveOrchestrationWorkerServer'> }
}
type AgentLaunchers = Pick<AgentWorkersPart, 'resolveOrchestrationAgentLauncher'>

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
    modelFromBotChat?: true
    effortFromBotChat?: true
    inheritedWorktree?: boolean
    inheritedCustomAcpAgent?: boolean
  }
>(
  runtime: RetryServerRuntime & { parts: { workers: AgentLaunchers } },
  db: OrchestrationDb,
  taskId: string | undefined,
  params: T
): Promise<
  T & {
    inheritedLaunchPreferences?: boolean
    inheritedWorktree?: boolean
    inheritedCustomAcpAgent?: boolean
  }
> {
  if (!params.retryOf || params.terminal) {
    return params
  }
  const priorContext = db.dispatches.getDispatchContextById(params.retryOf)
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
  const priorWorker = db.workerDispatches.getWorkerDispatch(params.retryOf)
  if (!priorWorker) {
    if (params.worktree === undefined && !params.on) {
      throw retryWorkspaceGoneError(params.retryOf)
    }
    return params
  }
  const prior = parseRetriedWorkerLaunchOptions(priorWorker.start_options, priorContext)
  const federatedPrior = db.federatedDispatches.getFederatedDispatch(params.retryOf)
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
  const priorIsLocalCustomAcp = !federatedPrior && Boolean(prior.agent && !isTuiAgent(prior.agent))
  const inheritedCustomAcpAgent = !params.on && params.agent === undefined && priorIsLocalCustomAcp
  const agent = params.agent ?? prior.agent
  const sameAgent = matchesRetriedAgent(
    runtime.parts.workers,
    Boolean(params.on),
    agent,
    prior,
    priorIsLocalCustomAcp,
    inheritedCustomAcpAgent
  )
  const callerSpecifiedPreferences = params.model !== undefined || params.effort !== undefined
  const { model, effort } = prior
  const inheritPreferences = !callerSpecifiedPreferences && sameAgent && Boolean(model || effort)
  if (
    agent === params.agent &&
    !inheritedCustomAcpAgent &&
    !inheritPreferences &&
    inherited.worktree === undefined
  ) {
    return params
  }
  return {
    ...params,
    ...inherited,
    ...(agent !== undefined ? { agent } : {}),
    ...(inheritedCustomAcpAgent ? { inheritedCustomAcpAgent: true } : {}),
    ...(inheritPreferences ? { model, effort, inheritedLaunchPreferences: true } : {}),
    ...(inheritPreferences && prior.modelFromBotChat ? { modelFromBotChat: true as const } : {}),
    ...(inheritPreferences && prior.effortFromBotChat ? { effortFromBotChat: true as const } : {})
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
      serverName,
      // The server's own worker-start checks the level against its listing.
      listedEfforts: params.agent === 'antigravity' ? ANTIGRAVITY_EFFORT_LEVELS : undefined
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
    const droppedWarning = formatDroppedInheritedLaunchWarning(args, error.message)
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
  return joined
    ? ({ ...answer, warning: joined } satisfies AddedReplyField<WorkerStartReceipt, 'warning'>)
    : answer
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
  launchers: AgentLaunchers,
  remoteServer: boolean,
  effectiveAgent: string | undefined,
  prior: RecordedWorkerLaunchOptions,
  priorIsLocalCustomAcp: boolean,
  inheritedCustomAcpAgent: boolean
): boolean {
  if (!effectiveAgent || !prior.agent) {
    return false
  }
  if (priorIsLocalCustomAcp) {
    if (remoteServer) {
      return false
    }
    if (inheritedCustomAcpAgent) {
      return true
    }
    if (effectiveAgent !== prior.agent) {
      return false
    }
    // Explicit --agent resolves configured executable aliases before custom ACP IDs.
    return resolveLauncher(launchers, effectiveAgent) === undefined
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
  const resolvedEffective = resolveLauncher(launchers, effectiveAgent)
  const resolvedPrior =
    resolveLauncher(launchers, prior.agent) ??
    (prior.requestedAgent ? resolveLauncher(launchers, prior.requestedAgent) : undefined)
  return resolvedEffective !== undefined && resolvedEffective === resolvedPrior
}

async function inheritRemoteRetryWorktree(
  runtime: RetryServerRuntime,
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
    const serverName = await remoteServerName(runtime, prior.environmentId, prior.recordedName)
    throw retryRemoteHostMismatchError(retryOf, serverName)
  }
  const targetServer = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(on)
  if (targetServer.environmentId !== prior.environmentId) {
    return {}
  }
  if (!prior.worktreeId) {
    if (prior.peerResolvesMissing) {
      return {}
    }
    throw retryWorkspaceGoneError(retryOf)
  }
  return { worktree: `id:${prior.worktreeId}`, inheritedWorktree: true }
}

export function resolveLauncher(launchers: AgentLaunchers, selector: string): string | undefined {
  if (isTuiAgent(selector)) {
    return selector
  }
  try {
    return launchers.resolveOrchestrationAgentLauncher(selector)
  } catch {
    return undefined
  }
}
