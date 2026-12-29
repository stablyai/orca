import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import { refuseAgentWorkerInStoppedDistro } from './admission/agent-worker-stopped-distro'
import { createLocalWorkerStartDispatch } from './local-worker-start-dispatch'
import { resolveLocalWorkerStartLaunch } from './launch/worker-opencode-model-preflight'
import { resolveDispatchCallerWorktreeId } from '../../orchestration-caller-workspace'
import {
  refuseUnmatchedWorkerSelector,
  workerStartTargetLabel
} from './worker-start-selector-refusal'
import { preflightWorkerLaunchMode } from './launch/worker-agent-host-preflight'
import { EXISTING_WORKTREE_SETUP, placeWorkerAgent } from './placement/worker-start-agent-placement'
import { resolveExistingWorkerWorkspace } from './placement/folder-worktree-placement'
import { resolveWorkerWorktreeCreationTarget } from './placement/worker-worktree-creation'
import type { LocalWorkerStartRequest } from './worker-start-input'
import {
  persistGatedSetupSpawnFailure,
  persistWorkerReadinessStage
} from './readiness/worker-setup-gate'
import { failWorkerStartWithReceipt } from './worker-start-receipt'
import {
  assertExplicitWorkerUsable,
  explicitWorkerWorkspace
} from './placement/explicit-worker-terminal-validation'
import { resolveDispatchAssigneeParty } from '../../../../../orchestration/addressing/orchestration-party'
import { chatAssigneeOf } from '../../chat-assignee-admission'
import { recordCreatedWorkerTerminalCustody } from './placement/created-worker-terminal-custody'
import {
  closeFailedSetupOnceRetryReady,
  releaseRetriedWorkerTerminal
} from '../release/retried-worker-terminal-release'
import { getWorkerTerminalAutoReleaseScheduler } from '../../../../../orchestration/terminal-authority/release/worker-terminal-auto-release-scheduler'
import { createWorkerTerminalBinder } from './placement/worker-placement-topology'
import {
  joinWorkerStartWarnings,
  reusedWorkerLaunchReceipt
} from './launch/worker-launch-preferences'
import { buildWorkerReadinessState } from './readiness/carried-worker-readiness'
import { deliverAndSettleWorkerStartReadiness } from './readiness/worker-start-readiness-settlement'
import { handOverWhenReady, wakeReusedSleptAgent } from './readiness/placed-worker-readiness'
import {
  prepareWorkerStartCard,
  recordWorkerStartOutcome
} from '../../../../../orchestration/workers/launch/worker-start-card'
import { rebindReusedStructuredWorker } from '../../structured-workers/orchestration-structured-worker-session'
import { placedWorkerParty } from '../follow-up/worker-follow-up-placement'
import { requiresVerifiedForegroundAgent } from '#shared/agent-status/process/agent-process-recognition'
import {
  pinVerifiedLaunchedAgentForeground,
  type LaunchedAgentWriteOwnership
} from '../../../../../terminal/wait/launched-agent-write-guard'
import type { WorkerReadinessWaitArgs } from './readiness/worker-start-background-readiness'

export async function startLocalWorker(args: LocalWorkerStartRequest): Promise<WorkerStartReceipt> {
  const { runtime, db, coordinator, callerSession, orchestrationMutation, followUp } = args
  const recordStart = await prepareWorkerStartCard(runtime, callerSession)
  // `--terminal` names a party: a chat by its `/clear` root address, as its Dispatch does.
  const terminal = args.params.terminal && resolveDispatchAssigneeParty(args.params.terminal, db)
  const params = terminal ? { ...args.params, terminal: terminal.address } : args.params
  const chat = terminal ? chatAssigneeOf(terminal) : null
  const requestedWorktree =
    params.worktree ?? (await explicitWorkerWorkspace(runtime, db, terminal, params.origin))
  const createsWorktree = requestedWorktree === 'new-child' || requestedWorktree === 'new-top-level'
  const creationTargetFor = (callerWorktreeId: string) =>
    resolveWorkerWorktreeCreationTarget({
      catalog: runtime.parts.catalog,
      requestedWorktree,
      callerWorktreeId,
      ...params
    })
  const coordinatorWorktreeId = await refuseUnmatchedWorkerSelector(
    { flag: '--from', value: params.from },
    () => resolveDispatchCallerWorktreeId(runtime, params.from, callerSession)
  )
  const existingWorktree =
    requestedWorktree === 'current' ? `id:${coordinatorWorktreeId}` : requestedWorktree
  await refuseAgentWorkerInStoppedDistro(args, {
    chat,
    existingWorktree,
    ...(createsWorktree && {
      creationRepo: async () => (await creationTargetFor(coordinatorWorktreeId)).repoSelector
    })
  })
  const targetLabel = workerStartTargetLabel({ ...args.params, createsWorktree, requestedWorktree })
  const resolvedLaunch = await resolveLocalWorkerStartLaunch({
    params,
    createsWorktree,
    existingWorktree,
    reopensTerminal: followUp?.reopensTerminal,
    targetLabel,
    runtime,
    resolveTarget: async () =>
      createsWorktree
        ? { repo: (await creationTargetFor(coordinatorWorktreeId)).repoSelector }
        : { worktree: existingWorktree }
  })
  const { agent } = resolvedLaunch
  const creationTarget = createsWorktree
    ? await creationTargetFor(coordinatorWorktreeId)
    : undefined
  let resolvedWorktree: { id: string; repoId: string } | undefined =
    await refuseUnmatchedWorkerSelector(targetLabel, () =>
      resolveExistingWorkerWorkspace(runtime, creationTarget, existingWorktree)
    )
  let deliveryAgent = agent ?? null
  if (terminal) {
    const observedAgent = await assertExplicitWorkerUsable({
      runtime,
      db,
      terminal,
      origin: params.origin,
      from: params.from,
      coordinator,
      resolvedWorktreeId: resolvedWorktree?.id
    })
    deliveryAgent = observedAgent ?? deliveryAgent
  }
  const preflight = await preflightWorkerLaunchMode({
    ...args,
    params,
    agent,
    resolvedWorktree,
    creationTarget,
    chat,
    reopensTerminal: followUp?.reopensTerminal,
    resolvedLaunch
  })
  let { mode } = preflight
  const { warning: retryLaunchWarning } = preflight
  if (followUp?.retainedChat) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  }
  const launch = terminal
    ? {
        ...preflight.launch,
        receipt: reusedWorkerLaunchReceipt(runtime.parts.mail, preflight.launch.receipt, terminal)
      }
    : preflight.launch
  const { run, started, retained, effects } = createLocalWorkerStartDispatch(args, {
    params,
    requestedWorktree,
    createsWorktree,
    mode,
    resolvedWorktreeId: resolvedWorktree?.id,
    repoSelector: creationTarget?.repoSelector,
    agent,
    launchReceipt: launch.receipt
  })
  releaseRetriedWorkerTerminal(runtime, db, params)
  if (params.terminal) {
    getWorkerTerminalAutoReleaseScheduler(runtime).holdForStart(
      started.dispatch.id,
      runtime.parts.records.getTerminalPaneKey(params.terminal)
    )
  }
  const task = started.task
  let terminalHandle = params.terminal
  let placed: Awaited<ReturnType<typeof placeWorkerAgent>> | undefined
  let failedStage = 'terminal_create'
  const onStage = (stage: string) => void (failedStage = stage)
  let result: WorkerStartReceipt
  const failStart = (error: unknown, stage = failedStage): Promise<WorkerStartReceipt> =>
    failWorkerStartWithReceipt({
      runtime,
      structuredSession: placed?.structuredSession ?? null,
      db,
      runId: run.id,
      taskId: task.id,
      dispatchId: started.dispatch.id,
      failedStage: stage,
      error,
      setup: placed?.setupReceipt ?? EXISTING_WORKTREE_SETUP,
      launch: placed?.launch ?? launch.receipt,
      mode,
      warning: joinWorkerStartWarnings(retryLaunchWarning, placed?.warning)
    })
  const recordOutcome = (outcome: unknown): void => {
    closeFailedSetupOnceRetryReady(runtime, db, params.retryOf, outcome)
    recordWorkerStartOutcome(recordStart, outcome, {
      reusedTerminal: Boolean(params.terminal),
      dispatchId: started.dispatch.id,
      taskId: task.id,
      workerAddress: terminalHandle,
      task: task.spec,
      agent: agent ?? null,
      followUp: args.followUp && { of: args.followUp.of, reopened: Boolean(placed?.reopened) }
    })
  }
  try {
    placed = await placeWorkerAgent({
      runtime,
      db,
      dispatchId: started.dispatch.id,
      taskId: task.id,
      terminalTitle: task.display_name || `worker-${task.id}`,
      params,
      requestedWorktree,
      creationTarget,
      orchestrationRunId: run.id,
      resolvedWorktree,
      mode,
      parentPermission: args.parentPermission,
      agent,
      launch,
      effects,
      onStage,
      followUp:
        retained && followUp && !terminal ? { ...followUp, reopen: retained.publish } : followUp
    })
    // New worktrees resolve host support after creation, so the final mode receipt may differ from preflight.
    mode = placed.mode
    terminalHandle = placed.terminalHandle
    const { structuredSession, setupReceipt, worktree } = placed
    const { workerChat, external, created, authority } = placedWorkerParty(placed, chat, terminal)
    const setupStage = {
      db,
      dispatchId: started.dispatch.id,
      worktreeId: worktree.id,
      terminalHandle,
      setup: setupReceipt,
      effects
    }
    recordCreatedWorkerTerminalCustody(runtime, setupStage, created && !structuredSession)
    if (persistGatedSetupSpawnFailure(setupStage)) {
      failedStage = 'setup_start'
      throw new Error('Setup terminal failed to start before the gated agent launch.')
    }
    if (!retained) {
      persistWorkerReadinessStage(setupStage)
    }

    const launchedAt = Date.now()
    failedStage = 'agent_readiness'
    // A structured worker's setup gate and its preamble's wait share one deadline: the timeout.
    const timeoutMs = params.timeoutMs ?? 60_000
    const readinessDeadline = Date.now() + timeoutMs
    const { requestId, readiness, carriedDelivery } = buildWorkerReadinessState({
      input: runtime.parts.input,
      setupStage,
      agent,
      reusesTerminal: Boolean(params.terminal),
      placed,
      requestId: orchestrationMutation?.requestId ?? started.dispatch.id
    })
    const slept = await wakeReusedSleptAgent(runtime, placed, workerChat, timeoutMs)
    // Fixed now: the hand-over may run later, from the background wait.
    const [placement, handle] = [placed, terminalHandle]
    const launchedAgent = external || workerChat ? null : deliveryAgent
    const wokenAgent = slept?.agent
    const reusedProcess =
      readiness.reusesTerminal && !workerChat
        ? runtime.parts.input.getTerminalPromptRequestBinding(handle)
        : undefined
    const warning = joinWorkerStartWarnings(retryLaunchWarning, placement.warning)
    const awaitingReceipt = { runId: run.id, taskId: task.id, launch: placed.launch, mode, warning }
    const bindTerminal = createWorkerTerminalBinder({
      runtime,
      setupStage,
      authority,
      external,
      sleptProcessIncarnation: slept?.processIncarnation,
      retained,
      reusedProcess
    })
    if (placement.startupPromptCarried) {
      bindTerminal()
    }
    const verifiedReadiness = workerReadinessWithOwnership({
      runtime,
      handle,
      readiness,
      startedAgent: wokenAgent ?? deliveryAgent,
      verifyForeground: !structuredSession && !workerChat && !placement.startupPromptCarried
    })
    const handOver = async (deliveryDeadline = readinessDeadline): Promise<WorkerStartReceipt> => {
      if (!reusedProcess) {
        bindTerminal()
      }
      if (workerChat) {
        rebindReusedStructuredWorker(handle, db)
      }
      return deliverAndSettleWorkerStartReadiness({
        runtime,
        db,
        run,
        task: placement.extraSpec
          ? { ...task, spec: `${task.spec}\n\n${placement.extraSpec}` }
          : task,
        dispatchId: started.dispatch.id,
        dispatchDepth: started.dispatch.depth,
        structuredSession,
        terminalHandle: handle,
        coordinatorHandle: params.from,
        devMode: params.devMode,
        requestId,
        agent: deliveryAgent,
        launchedAgent,
        initialOwnership: verifiedReadiness.getOwnership(),
        reusedProcess,
        bindReusedTerminal: reusedProcess && bindTerminal,
        wokenAgent,
        ...carriedDelivery(),
        setupReceipt,
        launchReceipt: placement.launch,
        mode,
        timeoutMs,
        readinessDeadline: deliveryDeadline,
        effects,
        terminalRevealWarning: warning,
        onStage
      })
    }
    result = await handOverWhenReady({
      runtime,
      structuredSession,
      workerChat: Boolean(workerChat),
      inStartupTerminal: Boolean(placement.inStartupTerminal),
      setupStage,
      readiness: verifiedReadiness.readiness,
      reusedProcess,
      timeoutMs,
      readinessDeadline,
      launchedAt,
      receipt: awaitingReceipt,
      onSetupFailed: () => onStage('setup_wait'),
      handOver,
      bindTerminal,
      onHandedOver: recordOutcome,
      fail: failStart
    })
  } catch (error) {
    result = await failStart(error)
  }
  recordOutcome(result)
  return result
}

/**
 * A verified-only worker must take its brief on the process readiness proved: a replacement
 * Step in the same PTY must not receive it. The first pin wins across background retries.
 */
function workerReadinessWithOwnership(args: {
  runtime: LocalWorkerStartRequest['runtime']
  handle: string
  readiness: WorkerReadinessWaitArgs
  startedAgent: WorkerReadinessWaitArgs['agent'] | null
  verifyForeground: boolean
}): {
  readiness: WorkerReadinessWaitArgs
  getOwnership: () => LaunchedAgentWriteOwnership | undefined
} {
  const { runtime, handle, readiness } = args
  const startedAgent = args.startedAgent
  let initialOwnership: LaunchedAgentWriteOwnership | undefined
  if (!args.verifyForeground || !startedAgent || !requiresVerifiedForegroundAgent(startedAgent)) {
    return { readiness, getOwnership: () => initialOwnership }
  }
  const verifiedAgent = startedAgent
  return {
    readiness: {
      ...readiness,
      onStartedAgentReady: async ({ deadline, signal }) => {
        if (initialOwnership) {
          return
        }
        const ownership = await pinVerifiedLaunchedAgentForeground(
          runtime,
          handle,
          verifiedAgent,
          signal
        )
        signal.throwIfAborted()
        if (Date.now() >= deadline) {
          throw new Error('timeout')
        }
        if (!ownership) {
          throw new Error('agent_not_in_foreground')
        }
        initialOwnership = ownership
      }
    },
    getOwnership: () => initialOwnership
  }
}
