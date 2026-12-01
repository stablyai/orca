import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  reusedWorkerLaunchReceipt,
  type OrchestrationWorkerLaunchReceipt
} from './launch/worker-launch-preferences'
import { resolveDispatchAssigneeParty } from '../../../../../orchestration/addressing/orchestration-party'
import type { WorkerStartInput } from './worker-start-input'
import type { startLocalWorker } from './local-worker-start'
import { resolveDispatchCreator } from '../../runs/dispatch-creator'
import { refuseClaimedWorkerTerminal } from '../../../../../orchestration/db/worker-dispatch/worker-terminal-claim'
import { qualifyLiveWorkerFollowUp } from './admission/worker-start-authority'
import { prepareRetainedWorkerChat } from '../follow-up/worker-follow-up-placement'
import { assertWorkerFollowUpUnclaimed } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { resolveBotWorkerConcurrencyPolicy } from '../../../../../../bots/bot-worker-limit'
import { resolveReuseExcludedDispatchId } from '../../../../../orchestration/db/worker-dispatch/bot-worker-reuse-slot'
import { acquirePendingLocalBotSlot } from '../../../../../orchestration/federation/remote-owned/remote-bot-concurrency'
import {
  shrinkOtherPeerAllowancesBeforeStart,
  syncRemoteBotConcurrencyAllowances
} from '../../../../../orchestration/federation/remote-owned/remote-bot-concurrency-sync'
import { reconcileUnknownRemoteFollowUpHolds } from '../../../../../orchestration/federation/remote-owned/remote-bot-follow-up-admission'
import type { WorkerEffect } from './placement/worker-placement-topology'

function isOwnedBySameBot(
  db: Parameters<typeof resolveBotWorkerConcurrencyPolicy>[1],
  dispatchId: string | undefined,
  policy: NonNullable<ReturnType<typeof resolveBotWorkerConcurrencyPolicy>>
): boolean {
  if (!dispatchId) {
    return false
  }
  const owner = db.getDispatchContextById(dispatchId)
  if (!owner) {
    return false
  }
  if (owner.bot_id !== null) {
    return owner.bot_id === policy.botId
  }
  return (
    policy.resolveLegacyBotId?.({
      runId: owner.run_id,
      creatorDispatchId: owner.creator_dispatch_id,
      creatorHandle: owner.creator_handle,
      creatorOrcaSessionId: owner.creator_orca_session_id,
      followUpOfDispatchId: owner.follow_up_of_dispatch_id,
      retryOfDispatchId: owner.retry_of_dispatch_id
    }) === policy.botId
  )
}

export type PreparedLocalBotSlot = {
  botId: string
  releasePendingSlot: () => void
}

/**
 * Reconciles any unresolved remote follow-up holds, reserves an in-process pending local slot so
 * concurrent starts/syncs do not widen peer allowances, and synchronously shrinks paired servers'
 * shared-quota allowances before admitting a local Bot worker.
 */
export async function prepareLocalBotConcurrencyBeforeStart(
  {
    runtime,
    db,
    coordinator,
    callerSession,
    existingTask,
    helperCreator,
    followUp
  }: Parameters<typeof startLocalWorker>[0],
  params: WorkerStartInput
): Promise<PreparedLocalBotSlot | undefined> {
  const creator = resolveDispatchCreator(runtime, params.from, callerSession)
  const candidateRunId =
    existingTask?.run_id ??
    params.run ??
    helperCreator?.run_id ??
    (coordinator ? db.getCurrentRunForCoordinator(coordinator)?.id : undefined)
  const resolvePolicy = () =>
    resolveBotWorkerConcurrencyPolicy(runtime, db, {
      creator,
      callerSession,
      coordinator,
      creatorDispatchId: helperCreator?.id,
      followUpOf: followUp?.of,
      retryOf: params.retryOf,
      runId: candidateRunId,
      reuseTerminalHandle: followUp?.retainedChat ? undefined : params.terminal
    })
  const initialPolicy = resolvePolicy()
  if (!initialPolicy || initialPolicy.limit === undefined) {
    return undefined
  }
  await reconcileUnknownRemoteFollowUpHolds(runtime, initialPolicy.botId)
  const policy = resolvePolicy()
  if (!policy || policy.limit === undefined) {
    return undefined
  }
  const reusedDispatchId = followUp?.retainedChat
    ? followUp.of
    : policy.reuseTerminal
      ? resolveReuseExcludedDispatchId(db, policy.reuseTerminal)
      : undefined
  if (isOwnedBySameBot(db, reusedDispatchId, policy)) {
    return undefined
  }
  const releasePendingSlot = acquirePendingLocalBotSlot(db, policy.botId)
  try {
    await shrinkOtherPeerAllowancesBeforeStart(runtime, policy.botId)
  } catch (error) {
    releasePendingSlot()
    void syncRemoteBotConcurrencyAllowances(runtime, policy.botId).catch(() => undefined)
    throw error
  }
  return { botId: policy.botId, releasePendingSlot }
}

export function createLocalWorkerStartDispatch(
  {
    runtime,
    db,
    bindRun,
    taskDeps,
    coordinator,
    callerSession,
    existingTask,
    orchestrationMutation,
    helperCreator,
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
    launchReceipt
  }: {
    params: WorkerStartInput
    requestedWorktree: string
    createsWorktree: boolean
    mode: WorkerStartModeReceipt
    resolvedWorktreeId: string | undefined
    repoSelector: string | undefined
    agent: TuiAgent | undefined
    launchReceipt: OrchestrationWorkerLaunchReceipt
  }
) {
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
  const retained = followUp?.retainedChat
    ? prepareRetainedWorkerChat(
        runtime,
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
  const startOptions = {
    worktree: requestedWorktree,
    mode,
    resolvedWorktreeId: resolvedWorktreeId ?? null,
    name: params.name ?? null,
    repo: repoSelector ?? params.repo ?? null,
    baseBranch: params.baseBranch ?? null,
    terminal: params.terminal ?? null,
    agent: agent ?? null,
    // Mail from a reuse start that never binds still names the agent already running there.
    launch: params.terminal
      ? reusedWorkerLaunchReceipt(
          runtime,
          launchReceipt,
          resolveDispatchAssigneeParty(params.terminal, db)
        )
      : launchReceipt,
    timeoutMs: params.timeoutMs ?? 60_000,
    setup: createsWorktree ? (params.setup ?? 'run') : 'not_applicable',
    setupSource: createsWorktree
      ? params.setup
        ? 'explicit_request'
        : 'orchestration_default'
      : 'existing_worktree'
  }
  const creator = resolveDispatchCreator(runtime, params.from, callerSession)
  const started = db.createStartingWorkerDispatch({
    creator,
    maxDepth: runtime.getNestedWorkerMaxDepth(),
    requiredCreatorDispatchId: helperCreator?.id,
    botConcurrency: resolveBotWorkerConcurrencyPolicy(runtime, db, {
      creator,
      callerSession,
      coordinator,
      creatorDispatchId: helperCreator?.id,
      followUpOf: followUp?.of,
      retryOf: params.retryOf,
      runId: run.id,
      reuseTerminal: retained
        ? {
            terminalHandle: retained.authority.handle,
            paneKey: retained.authority.paneKey,
            processIncarnation: retained.authority.processIncarnation,
            hostScope: retained.authority.hostScope
          }
        : undefined,
      reuseTerminalHandle: retained ? undefined : params.terminal
    }),
    taskId: existingTask?.id,
    taskSpec: params.spec,
    adoptTaskId: params.adoptTaskId,
    taskTitle: params.taskTitle,
    taskDeps,
    // A helper's Task sits under its creator's Task, so the Run's Task tree shows who started it.
    taskParentId: params.parent ?? helperCreator?.task_id,
    taskRunId: run.id,
    // A handle-less session creates root Tasks: Task lineage is recorded by terminal only.
    taskCreatedByTerminalHandle: coordinator?.terminalHandle ?? undefined,
    taskCreatedByPaneKey: coordinator?.paneKey ?? undefined,
    taskCreatedByProcessIncarnation: coordinator?.terminalHandle
      ? (runtime.getTerminalProcessIncarnation(coordinator.terminalHandle) ?? undefined)
      : undefined,
    taskCreatedByRunGeneration: run.consumer_generation,
    retryOf: params.retryOf,
    startOptions,
    runtimeEpoch: runtime.getRuntimeId(),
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
    ...(params.origin ? { originRef: params.origin } : {}),
    ...(params.forQuestion ? { forMessageId: params.forQuestion } : {}),
    ...(chatLineage ? { chatLineage } : {})
  })
  return { run, started, retained, effects }
}
