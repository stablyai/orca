import {
  logWorkerLaunchObservationFailure,
  recordWorkerLaunchObservation
} from '../../../../../../orchestration/workers/launch/worker-launch-observation'
import { workerSelection } from '../../../../../../../../shared/orchestration/workers/worker-settings'
import {
  AGENT_PROMPT_EFFECT_TIMEOUT_MS,
  ORCHESTRATION_WORKER_START_CLIENT_GRACE_MS
} from '../../../../../../../../shared/orchestration/orchestration-timing-budgets'
import { agentSessionSendSubmission } from '#shared/agent-session/agent-session-wire'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { AgentPromptExpectedBinding } from '../../../../../../terminal/input/agent-prompt-write-options'
import type { RunRow, TaskRow } from '../../../../../../orchestration/db/orchestration-records'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { RuntimeTerminalPromptDelivery } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import {
  agentStartCeilingText,
  deliverWorkerDispatchPreamble
} from './deliver-worker-dispatch-preamble'
import { SUBMIT_WITHHELD_STAGE } from '../../../../../../orchestration/workers/turn-stops/unconfirmed-start-evidence'
import { confirmUnknownWorkerStart } from '../../../../../../orchestration/workers/turn-stops/worker-working-observation'
import {
  WORKER_AGENT_STARTING_STAGE,
  WORKER_AWAITING_AGENT_STAGE
} from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import { reportedWorkerOutcome } from '../worker-start-receipt'
import { chatAssigneeSessionId } from '../../../../../../orchestration/workers/lifecycle/chat-assignee'
import {
  joinWorkerStartWarnings,
  type OrchestrationWorkerLaunchReceipt
} from '../launch/worker-launch-preferences'
import {
  describeUnobservedWorkerTurnStart,
  observeWorkerTurnStart,
  type WorkerTurnStartObservation
} from './worker-start-turn-observation'
import {
  monitorWorkerSetup,
  type createStructuredWorkerSessionForWorktree,
  type WorkerEffect,
  type WorkerSetupReceipt
} from '../placement/worker-placement-topology'
import { agentChatPermissionModeCopy } from '../../../../../../../../shared/agent-session/options/permissions/structured-agent-session-permission-option'
import { tuiAgentDisplayName } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS } from '../../../../../../../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt-contract'
import { firstStartFellBackToAsk } from '../../../../../../../native-chat/agent-session-wire/startup/structured-agent-session-refused-auto-fallback'

type StructuredSession = Awaited<ReturnType<typeof createStructuredWorkerSessionForWorktree>> | null

/** Claim ready only for proven turn start or unsupported observation; supported-but-unobserved starts remain start_unknown. */
export async function deliverAndSettleWorkerStartReadiness(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  run: RunRow
  task: TaskRow
  dispatchId: string
  dispatchDepth: number
  structuredSession: StructuredSession
  terminalHandle: string
  coordinatorHandle: string
  devMode: boolean | undefined
  requestId: string
  agent: string | null
  /** The agent this start launched into `terminalHandle`; null when the caller supplied it. */
  launchedAgent: string | null
  /** The process the caller's terminal ran when this start took it; its brief goes to no other. */
  reusedProcess?: AgentPromptExpectedBinding
  /** Takes a reused terminal for this worker, right before its brief is typed. */
  bindReusedTerminal?: () => void
  /** The slept agent this start resumed in the caller's `terminalHandle`. */
  wokenAgent?: string | null
  /** True when the Windows brief pointer rode the fresh terminal's launch command line (no PTY paste). */
  startupPromptCarried?: boolean
  /** Spawn-registered (or already-observed) delivery receipt for a carried launch. */
  carriedPromptDelivery?: RuntimeTerminalPromptDelivery
  setupReceipt: WorkerSetupReceipt
  launchReceipt: OrchestrationWorkerLaunchReceipt
  mode: WorkerStartModeReceipt
  /** The caller's timeout, as the receipt reports it. */
  timeoutMs: number
  /** When the caller's timeout runs out; a structured preamble waits on its agent until then. */
  readinessDeadline: number
  effects: WorkerEffect[]
  terminalRevealWarning: string | undefined
  /** Keeps the caller's failure receipt naming the stage that actually failed. */
  onStage: (stage: 'dispatch_input' | 'turn_observation') => void
}): Promise<unknown> {
  const { runtime, db, run, task, structuredSession, terminalHandle, effects } = args

  args.onStage('dispatch_input')
  // Recorded, so a start a restart cuts from here on is known to have handed its brief over. A reused
  // terminal's bind records it instead, right before the brief is typed.
  db.workerStages.recordWorkerStage({
    dispatchId: args.dispatchId,
    stage: args.reusedProcess ? WORKER_AWAITING_AGENT_STAGE : 'dispatch_input'
  })
  const deliveryStartedAt = Date.now()
  const delivery = args.startupPromptCarried
    ? {
        prompt: args.carriedPromptDelivery
      }
    : await deliverWorkerDispatchPreamble({
        configured: workerSelection(args.launchReceipt.effective),
        requested: args.launchReceipt.requested,
        runtime,
        db,
        structuredSession,
        terminalHandle,
        dispatchId: args.dispatchId,
        dispatchDepth: args.dispatchDepth,
        runId: run.id,
        taskId: task.id,
        taskSpec: task.spec,
        coordinatorHandle: args.coordinatorHandle,
        devMode: args.devMode,
        requestId: args.requestId,
        launchedAgent: args.launchedAgent,
        reusedProcess: args.reusedProcess,
        bindReusedTerminal: args.bindReusedTerminal,
        wokenAgent: args.wokenAgent,
        readinessTimeoutMs: Math.max(0, args.readinessDeadline - Date.now())
      })
  const warning = joinWorkerStartWarnings(
    args.terminalRevealWarning,
    await workerPermissionWarning(structuredSession)
  )
  effects.push({
    kind: 'dispatch_input',
    role: 'agent',
    id: terminalHandle,
    state: 'accepted'
  })

  args.onStage('turn_observation')
  // Accepted writes need positive turn-start evidence when supported; structured sends prove acceptance or remain held.
  const promptDelivery = delivery.prompt
  const turnStart: WorkerTurnStartObservation =
    delivery.structuredTurnStart ??
    (await observeWorkerTurnStart({
      runtime,
      db,
      dispatchId: args.dispatchId,
      terminalHandle,
      prompt: promptDelivery,
      // Why: a delivery that waited out a held Windows paste must still fit the client's grace.
      timeoutMs: Math.min(
        AGENT_PROMPT_EFFECT_TIMEOUT_MS,
        Math.max(0, ORCHESTRATION_WORKER_START_CLIENT_GRACE_MS - (Date.now() - deliveryStartedAt))
      )
    }))
  const deliveredPrompt = turnStart.prompt ?? promptDelivery
  monitorWorkerSetup({
    runtime,
    db,
    runId: run.id,
    dispatchId: args.dispatchId,
    setupReceipt: args.setupReceipt,
    effects
  })
  const launch =
    structuredSession && turnStart.acceptedMessageId
      ? observedWorkerLaunch(
          db,
          args.dispatchId,
          structuredSession,
          turnStart.acceptedMessageId,
          args.launchReceipt
        )
      : args.launchReceipt
  // A worker report can settle the dispatch while turn observation is outstanding.
  const currentWorker = db.workerDispatches.getWorkerDispatch(args.dispatchId)
  const alreadySettled = currentWorker && currentWorker.state !== 'starting'
  // Only Orca's own worker chat queues behind its own turn, so its card is sure to run; a user's chat may drop it.
  const queuedOnOwnWorker =
    turnStart.queued === true &&
    db.workerTerminals.getWorkerTerminalResourceByOwner(args.dispatchId)?.ownership_state ===
      'owned'
  if (structuredSession && turnStart.pendingMessageId) {
    void confirmHeldBrief(
      db,
      args.dispatchId,
      structuredSession,
      turnStart.pendingMessageId,
      args.launchReceipt
    )
  }
  if (turnStart.agentStarting && !alreadySettled) {
    // Its agent has not attached yet: the host hands the held brief over when it does.
    const worker = db.workerDispatches.markWorkerStartUnknown(
      args.dispatchId,
      WORKER_AGENT_STARTING_STAGE,
      turnStart.reason ?? describeUnobservedWorkerTurnStart(args.agent),
      effects
    )
    return {
      runId: run.id,
      taskId: task.id,
      dispatchId: args.dispatchId,
      state: 'starting',
      stage: worker.stage,
      setup: args.setupReceipt,
      launch: args.launchReceipt,
      mode: args.mode,
      timeoutMs: args.timeoutMs,
      effects,
      residualResources: [],
      nextCommands: [`orca orchestration worker-show --dispatch ${args.dispatchId} --json`],
      next: `Worker ${terminalHandle} (Dispatch ${args.dispatchId}) is live, but its agent hasn't finished starting. Orca holds the task and hands it over once the agent is up; the worker then runs it and reports as usual. If the start fails, or the agent isn't up within ${agentStartCeilingText()}, Orca sends you an error report. Sending the task again would run it twice once the agent is up.`,
      ...(warning ? { warning } : {})
    }
  }
  if (turnStart.verdict === 'unobserved' && !queuedOnOwnWorker && !alreadySettled) {
    // Keep authority and terminal for recovery reports, but never claim ready for an unobserved turn.
    effects.push({
      kind: 'dispatch_input',
      role: 'agent',
      id: terminalHandle,
      state: 'turn_unobserved'
    })
    const reason = turnStart.reason ?? describeUnobservedWorkerTurnStart(args.agent)
    const submit = deliveredPrompt?.submit
    const worker = db.workerDispatches.markWorkerStartUnknown(
      args.dispatchId,
      // Durable, so a report a restart sends still warns that Enter would answer the dialog.
      submit && 'withheldFor' in submit ? SUBMIT_WITHHELD_STAGE : 'turn_start_unobserved',
      reason,
      effects
    )
    // The coordinator may end its turn on this receipt; a start that never begins must still reach it.
    void runtime.parts.workers
      .reportUnconfirmedWorkerStart(args.dispatchId, {
        readyAt: deliveryStartedAt,
        prompt: deliveredPrompt
      })
      .catch((error: unknown) => {
        console.warn('[orchestration] reporting an unconfirmed worker start failed', error)
      })
    return {
      runId: run.id,
      taskId: task.id,
      dispatchId: args.dispatchId,
      state: 'outcome_unknown',
      stage: worker.stage,
      turnStart: turnStart.verdict,
      lastError: reason,
      setup: args.setupReceipt,
      launch: args.launchReceipt,
      mode: args.mode,
      timeoutMs: args.timeoutMs,
      effects,
      ...(deliveredPrompt ? { prompt: deliveredPrompt } : {}),
      residualResources: JSON.parse(worker.residual_resources) as unknown[],
      nextCommands: [
        `orca orchestration worker-show --dispatch ${args.dispatchId} --json`,
        // A structured worker or a chat has no screen to read.
        ...(structuredSession || chatAssigneeSessionId(terminalHandle)
          ? []
          : [`orca terminal read --terminal ${terminalHandle} --screen`]),
        `orca orchestration worker-abandon --dispatch ${args.dispatchId} --json`
      ],
      ...(warning ? { warning } : {})
    }
  }
  const worker = alreadySettled
    ? currentWorker
    : db.workerDispatches.markWorkerDispatchReady(args.dispatchId, effects)
  const reportedOutcome = reportedWorkerOutcome(worker)
  return {
    runId: run.id,
    taskId: task.id,
    dispatchId: args.dispatchId,
    state: reportedOutcome ? 'ready' : worker.state,
    stage: worker.stage,
    ...(reportedOutcome ? { workerOutcome: reportedOutcome } : {}),
    turnStart: queuedOnOwnWorker ? 'queued' : turnStart.verdict,
    setup: args.setupReceipt,
    launch,
    mode: args.mode,
    timeoutMs: args.timeoutMs,
    effects,
    ...(deliveredPrompt ? { prompt: deliveredPrompt } : {}),
    residualResources: [],
    ...(warning ? { warning } : {})
  }
}

function observedWorkerLaunch(
  db: OrchestrationDb,
  dispatchId: string,
  session: NonNullable<StructuredSession>,
  clientMessageId: string,
  receipt: OrchestrationWorkerLaunchReceipt
): OrchestrationWorkerLaunchReceipt {
  const { requested } = receipt
  if (requested.agent !== 'hermes' || !requested.model) {
    return receipt
  }
  let confirmed: Readonly<Record<string, string>> | undefined
  try {
    confirmed = session.host.deps.adapter.readTaskOptions?.({
      sessionId: session.identity.sessionId,
      dispatchId,
      clientMessageId
    })
  } catch (error) {
    logWorkerLaunchObservationFailure(error)
    return receipt
  }
  if (!confirmed?.model || (requested.effort && confirmed.effort !== requested.effort)) {
    return receipt
  }
  const launch = {
    ...receipt,
    effective: {
      agent: requested.agent,
      model: confirmed.model,
      effort: confirmed.effort ?? null
    }
  }
  return recordWorkerLaunchObservation(db, dispatchId, launch) ? launch : receipt
}

/** A worker whose agent turned its first-start Auto down on this account runs in Ask. */
async function workerPermissionWarning(session: StructuredSession): Promise<string | undefined> {
  const record = session?.host.deps.store.getRecord(session.identity.sessionId)
  if (!session || record?.permissionMode !== 'ask') {
    return undefined
  }
  const opened = await session.host.conversation(session.identity.sessionId).catch(() => null)
  if (!firstStartFellBackToAsk(opened)) {
    return undefined
  }
  const agent = record.provider
  const label = (mode: 'ask' | 'auto') => agentChatPermissionModeCopy(agent, mode).label
  return `${tuiAgentDisplayName(agent) ?? agent} doesn't offer ${label('auto')} on this computer or account, so this worker runs in ${label('ask')}.`
}

/** The agent may be seen working before its start is marked unknown, and then nothing clears the mark:
 *  the agent taking the brief it was sent does. */
async function confirmHeldBrief(
  db: OrchestrationDb,
  dispatchId: string,
  session: NonNullable<StructuredSession>,
  clientMessageId: string,
  receipt: OrchestrationWorkerLaunchReceipt
): Promise<void> {
  const { host, identity } = session
  try {
    const settled = await host.waitForSendSettlement(identity.sessionId, clientMessageId, {
      until: 'dispatched',
      budgetMs: STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS
    })
    const submission = agentSessionSendSubmission(settled?.value)
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    if (
      submission?.dispatchState === 'accepted' &&
      submission.clientMessageId === clientMessageId &&
      dispatch?.assignee_handle === identity.handle &&
      db.workerStops.isDispatchProcessCurrent({
        dispatchId,
        paneKey: identity.paneKey,
        processIncarnation: identity.processIncarnation
      })
    ) {
      const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
      // A report revokes authority, but the accepted message still proves what ran.
      if (reportedWorkerOutcome(worker)) {
        observedWorkerLaunch(db, dispatchId, session, clientMessageId, receipt)
        return
      }
      if (dispatch.capability_revoked_at || !worker) {
        return
      }
      if (
        worker.state === 'start_unknown' &&
        (worker.stage === WORKER_AGENT_STARTING_STAGE || worker.stage === 'turn_start_unobserved')
      ) {
        confirmUnknownWorkerStart(db, dispatchId)
      } else if (worker.state !== 'ready') {
        return
      }
      observedWorkerLaunch(db, dispatchId, session, clientMessageId, receipt)
    }
  } catch (error) {
    console.warn('[orchestration] observing a held worker brief failed', dispatchId, error)
  }
}
