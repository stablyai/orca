import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { AgentWorkersPart } from '../../../../../orchestration/workers/agent-workers-part'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrchestrationWorkerLaunchReceipt } from './launch/worker-launch-preferences'
import {
  normalizeWorkerFallbackEntries,
  readWorkerFallbackEntries,
  resolveWorkerFallbackAgents,
  workerFallbackFields,
  type WorkerFallbackEntry
} from '#shared/orchestration/workers/worker-agent-fallback'
import {
  fallbackEffortOffered,
  fallbackModelRefusal
} from '#shared/bots/fallback/fallback-agent-entries'
import { formatFallbackEntry } from '#shared/bots/fallback/fallback-agent-entry-spec'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { WorkerStartInput } from './worker-start-input'
import { customAcpLaunchSpecFor } from '../../../../../../acp/launch/custom-acp-launch-registry'
import type { startLocalWorker } from './local-worker-start'
import {
  dispatchWithoutGitHub,
  cannotKeepGitHubApart,
  keepsGitHubApart
} from '../../../../../orchestration/workers/launch/worker-without-github-mark'
import { resolveDispatchCreator, startingDispatchCreator } from '../../runs/dispatch-creator'
import { refuseClaimedWorkerTerminal } from '../../../../../orchestration/db/worker-dispatch/worker-terminal-claim'
import { qualifyLiveWorkerFollowUp } from './admission/worker-start-authority'
import { prepareRetainedWorkerChat } from '../follow-up/worker-follow-up-placement'
import { assertWorkerFollowUpUnclaimed } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { WorkerEffect } from './placement/worker-placement-topology'

type FallbackWorkers = Pick<
  AgentWorkersPart,
  'getSharedFallbackAgents' | 'resolveOrchestrationAgentLauncher'
>

/** The agents still to try after this one, and, on a Dispatch started by a switch, where it came from.
 *  A launcher alias counts as the agent it starts, so it is never tried twice. */
function fallbackStartOptions(
  workers: FallbackWorkers,
  params: WorkerStartInput,
  agent: string | undefined,
  /** The model the launch settled on: a bot chat's is dropped where its host cannot run it. */
  model: string | null
) {
  const requested =
    params.fallbackAgents === undefined
      ? undefined
      : readWorkerFallbackEntries(params.fallbackAgents, params.fallbackEntries)
  const list = resolveWorkerFallbackAgents({
    requested,
    shared: requested === undefined ? workers.getSharedFallbackAgents() : [],
    movedByFallback: params.agentFallbackFrom !== undefined,
    modelPinned: params.model !== undefined && !params.modelFromBotChat,
    reusedTerminal: Boolean(params.terminal),
    onServer: Boolean(params.on)
  })
  const resolved = list.map((entry) => ({ ...entry, agent: resolvedAgent(workers, entry.agent) }))
  if (requested !== undefined && params.agentFallbackFrom === undefined) {
    refuseChangedFallbackEntries(list, resolved)
  }
  // A shared entry no worker can launch is no reason to stop this one; the saved list keeps it.
  const usable =
    requested === undefined
      ? resolved.filter((entry) => !entry.model || !workerModelLaunchRefusal(entry.agent))
      : resolved
  const entries = normalizeWorkerFallbackEntries({ agent, model: model ?? undefined }, usable)
  return {
    ...workerFallbackFields(entries),
    ...(params.agentFallbackFrom ? { agentFallback: params.agentFallbackFrom } : {})
  }
}

/** A requested entry whose alias resolves to an agent without its model or effort is refused, never
 *  dropped or changed, so the start never runs on a list other than the one asked for. */
function refuseChangedFallbackEntries(
  requested: readonly WorkerFallbackEntry[],
  resolved: readonly WorkerFallbackEntry[]
): void {
  for (const [index, entry] of resolved.entries()) {
    const { model, effort } = entry
    if (!model) {
      continue
    }
    const named = formatFallbackEntry(requested[index] ?? entry)
    const refusal = fallbackModelRefusal(entry.agent, model)
    const reason =
      refusal ??
      workerModelLaunchRefusal(entry.agent) ??
      (effort && !fallbackEffortOffered(entry.agent, model, effort)
        ? `${entry.agent} model "${model}" does not offer effort "${effort}".`
        : undefined)
    if (reason) {
      throw new OrchestrationError(
        'invalid_argument',
        `Fallback agent "${named}" cannot start: ${reason}`,
        { effectsApplied: false }
      )
    }
  }
}

/** worker-start applies a model only on agents whose catalog takes launch-time preferences. */
function workerModelLaunchRefusal(agent: string): string | undefined {
  if (customAcpLaunchSpecFor(agent)) {
    return 'a custom ACP worker uses its configured chat settings.'
  }
  if (
    !isTuiAgent(agent) ||
    getAgentSessionOptionLaunchCatalog(agent)?.supportsWorkerLaunchPreferences
  ) {
    return undefined
  }
  return `${agent} does not support launch-time model selection.`
}

function resolvedAgent(workers: FallbackWorkers, selector: string): string {
  if (isTuiAgent(selector)) {
    return selector
  }
  try {
    return workers.resolveOrchestrationAgentLauncher(selector) ?? selector
  } catch {
    return selector
  }
}

export function createLocalWorkerStartDispatch(
  {
    runtime,
    db,
    bindRun,
    taskDeps,
    coordinator,
    callerSession,
    callerScope,
    startedFor,
    existingTask,
    orchestrationMutation,
    helperCreator,
    itemWaitEvent,
    handoffMessageId,
    followUp,
    chatLineage
  }: Parameters<typeof startLocalWorker>[0],
  {
    params,
    requestedWorktree,
    createsWorktree,
    mode,
    resolvedWorktreeId,
    repoSelector,
    agent,
    launchReceipt,
    isAway
  }: {
    params: WorkerStartInput
    requestedWorktree: string
    createsWorktree: boolean
    mode: WorkerStartModeReceipt
    resolvedWorktreeId: string | undefined
    repoSelector: string | undefined
    agent: string | undefined
    launchReceipt: OrchestrationWorkerLaunchReceipt
    /** Its bot may not use this computer's GitHub sign-in. */
    isAway: boolean
  }
) {
  // Refuses a changed fallback list before any effect.
  const fallbackOptions = fallbackStartOptions(
    runtime.parts.workers,
    params,
    agent,
    launchReceipt.requested.model
  )
  const retainedRun = followUp?.retainedChat ? bindRun() : undefined
  if (retainedRun && followUp) {
    qualifyLiveWorkerFollowUp(
      runtime,
      coordinator,
      params.from,
      callerSession,
      retainedRun.id,
      followUp
    )
    assertWorkerFollowUpUnclaimed(db, followUp.of)
  }
  // No await from the native tab and claim checks through the Dispatch insert.
  followUp?.assertReusable?.(isAway)
  const retained = followUp?.retainedChat
    ? prepareRetainedWorkerChat(
        runtime.parts.chats,
        db,
        followUp.retainedChat,
        resolvedWorktreeId,
        Boolean(params.terminal)
      )
    : undefined
  refuseClaimedWorkerTerminal(
    db,
    retained?.authority.handle ?? params.terminal,
    runtime,
    followUp?.of,
    retained?.authority.paneKey
  )
  const run = retainedRun ?? bindRun()
  const effects: WorkerEffect[] = resolvedWorktreeId
    ? [
        { kind: 'worktree', action: 'reused', id: resolvedWorktreeId },
        { kind: 'setup', action: 'not_applicable', state: 'not_applicable' }
      ]
    : []
  const gitHub = admitWithoutGitHub({
    runtime,
    db,
    params,
    callerSession,
    followUp,
    existingTask,
    mode: mode.mode,
    agent
  })
  const startOptions = {
    itemWaitEvent,
    worktree: requestedWorktree,
    mode,
    resolvedWorktreeId: resolvedWorktreeId ?? null,
    name: params.name ?? null,
    repo: repoSelector ?? params.repo ?? null,
    baseBranch: params.baseBranch ?? null,
    terminal: params.terminal ?? null,
    agent: agent ?? null,
    ...fallbackOptions,
    ...(params.modelFromBotChat ? { modelFromBotChat: true } : {}),
    ...(params.effortFromBotChat ? { effortFromBotChat: true } : {}),
    launch: launchReceipt,
    timeoutMs: params.timeoutMs ?? 60_000,
    setup: createsWorktree ? (params.setup ?? 'run') : 'not_applicable',
    setupSource: createsWorktree
      ? params.setup
        ? 'explicit_request'
        : 'orchestration_default'
      : 'existing_worktree',
    ...gitHub
  }
  const started = db.workerStarts.createStartingWorkerDispatch({
    creator: startingDispatchCreator(runtime, params.from, callerSession, callerScope, startedFor),
    maxDepth: runtime.parts.orchestration.getNestedWorkerMaxDepth(),
    requiredCreatorDispatchId: helperCreator?.id,
    taskId: existingTask?.id,
    taskSpec: params.spec,
    adoptTaskId: params.adoptTaskId,
    taskTitle: params.taskTitle,
    taskDisplayName: params.taskDisplayName,
    taskDeps,
    // A helper's Task sits under its creator's Task, so the Run's Task tree shows who started it.
    taskParentId: params.parent ?? helperCreator?.task_id,
    taskRunId: run.id,
    // A handle-less session creates root Tasks: Task lineage is recorded by terminal only.
    taskCreatedByTerminalHandle: coordinator?.terminalHandle ?? undefined,
    taskCreatedByPaneKey: coordinator?.paneKey ?? undefined,
    taskCreatedByProcessIncarnation: coordinator?.terminalHandle
      ? (runtime.parts.records.getTerminalProcessIncarnation(coordinator.terminalHandle) ??
        undefined)
      : undefined,
    taskCreatedByRunGeneration: run.consumer_generation,
    retryOf: params.retryOf,
    startOptions,
    runtimeEpoch: runtime.parts.host.getRuntimeId(),
    mutationReceipt: orchestrationMutation,
    followUpOf: followUp?.of,
    retainedChat: retained
      ? {
          authority: retained.authority,
          worktreeId: retained.worktreeId,
          effects: [
            ...effects,
            { kind: 'terminal', role: 'agent', action: 'reused', id: retained.authority.handle }
          ]
        }
      : undefined,
    acceptedBy: followUp?.acceptedBy,
    takesMailOf: followUp?.takesMailOf,
    answersDispatch: followUp?.answersDispatch,
    handoffMessageId,
    ...(params.origin ? { originRef: params.origin } : {}),
    ...(params.forQuestion
      ? { forMessageId: params.forQuestion, questionInferred: params.questionInferred }
      : {}),
    ...(chatLineage ? { chatLineage } : {})
  })
  return { run, started, retained, effects }
}

/** Whether this worker was ordered without GitHub, here or by an earlier run or the worker it is under. */
function admitWithoutGitHub({
  runtime,
  db,
  params,
  callerSession,
  followUp,
  existingTask,
  mode,
  agent
}: Pick<
  Parameters<typeof startLocalWorker>[0],
  'runtime' | 'db' | 'params' | 'callerSession' | 'followUp' | 'existingTask'
> & {
  mode: WorkerStartModeReceipt['mode']
  agent: string | undefined
}): { withoutGitHub?: true } {
  const sameTask = existingTask?.id ?? params.adoptTaskId
  const lastRun = sameTask ? db.dispatches.getDispatchContext(sameTask) : undefined
  const withoutGitHub =
    // Only a paired Orca orders it; a retry or follow-up, and every worker under one, keeps it.
    (params.withoutGitHub === true && callerSession?.kind === 'peer') ||
    [params.retryOf, followUp?.of, lastRun?.id].some((id) => dispatchWithoutGitHub(db, id)) ||
    db.dispatchDepth.creatorIsWithoutGitHub(
      resolveDispatchCreator(runtime, params.from, callerSession)
    )
  // What a follow-up continues is a chat already.
  if (withoutGitHub && !followUp && (params.terminal || !keepsGitHubApart(mode, agent))) {
    throw cannotKeepGitHubApart(agent, params.terminal)
  }
  return withoutGitHub ? { withoutGitHub } : {}
}
