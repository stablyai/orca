import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  orcaSessionIdOrHandle,
  resolveDispatchAssigneeParty
} from '../../../../../../orchestration/addressing/orchestration-party'
import {
  buildDispatchPreamble,
  type PreambleParams
} from '../../../../../../orchestration/workers/launch/worker-dispatch-preamble'
import {
  buildWindowsDispatchBriefPointerForTarget,
  shouldUseWindowsDispatchBriefPointer
} from '../../../../../../orchestration/workers/launch/dispatch-brief-delivery'
import { resolveDeliveryDispatchCliTarget } from '../../../../../../orchestration/workers/launch/orchestration-cli-command'
import { sendAgentTurn } from '../../../../../../orchestration/turn-delivery/send-agent-turn'
import {
  createWorkerBriefWriteGuard,
  sendGuardedWorkerBrief
} from '../../../../../../terminal/wait/launched-agent-write-guard'
import type { AgentPromptExpectedBinding } from '../../../../../../terminal/input/agent-prompt-write-options'
import { mayWorkerTakeBrief } from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import { sendStructuredWorkerPreamble } from '../../../structured-workers/orchestration-structured-worker-session'
import { chatAssigneeOf } from '../../../chat-assignee-admission'
import { nameStartedCodexChatWorker } from '../../codex-worker-thread'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { sendChatTask, type ChatTaskDelivery } from '../../../chat-task-delivery'
import { chooseSessionDispatchPreamble } from '../../../../../../orchestration/workers/launch/held-dispatch-preamble'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { dispatchTaskSource } from '../../../../../../orchestration/coordinator/dispatch/dispatch-task-source'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { WorkerTurnStartObservation } from './worker-start-turn-observation'
import { STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS } from '../../../../../../../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt-contract'
import type { createStructuredWorkerSessionForWorktree } from '../placement/worker-placement-topology'

type StructuredSession = Awaited<ReturnType<typeof createStructuredWorkerSessionForWorktree>> | null

/** Teach every worker the same verbs; vary only identity/surface wording and transport.
 * PTY writes return queued/accepted; structured turns may stay held while agents start. Unobserved starts remain unknown, never torn down.
 * Busy chat tasks queue as cards, like input waiting in busy terminals. */
export async function deliverWorkerDispatchPreamble(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  structuredSession: StructuredSession
  terminalHandle: string
  dispatchId: string
  configured?: PreambleParams['configured']
  dispatchDepth: number
  runId: string
  taskId: string
  taskSpec: string
  coordinatorHandle: string
  devMode: boolean | undefined
  requestId: string
  /** The agent this worker start launched into `terminalHandle`; absent for a caller's terminal. */
  launchedAgent?: string | null
  /** The process a caller's terminal must still run to be sent the brief. */
  reusedProcess?: AgentPromptExpectedBinding
  /** Takes that terminal for this worker once nothing refuses the brief: a refused start leaves it alone. */
  bindReusedTerminal?: () => void
  /** The slept agent this worker start resumed in the caller's terminal. */
  wokenAgent?: string | null
  /** The caller's readiness budget; a structured worker's start counts against it. */
  readinessTimeoutMs?: number
}): Promise<{
  prompt?: RuntimeTerminalSend['prompt']
  structuredTurnStart?: WorkerTurnStartObservation
}> {
  const { runtime, structuredSession, terminalHandle } = args
  // A reused structured worker is a chat too, though its handle is not an Orca session ID.
  const chat = structuredSession
    ? null
    : chatAssigneeOf(resolveDispatchAssigneeParty(terminalHandle, args.db))
  const cliTarget = await resolveDeliveryDispatchCliTarget(runtime, terminalHandle, {
    recheckLiveForeground: !chat && !structuredSession && !args.launchedAgent,
    fallbackAgent: args.launchedAgent ?? args.structuredSession?.identity.agent
  })
  const preambleParams = {
    configured: args.configured,
    // Only depth gates nesting; resolve structured callers' workspace so they can dispatch like PTY workers.
    canDispatchSubWorkers:
      args.dispatchDepth < runtime.parts.orchestration.getNestedWorkerMaxDepth(),
    taskId: args.taskId,
    dispatchId: args.dispatchId,
    taskSpec: args.taskSpec,
    coordinatorHandle: orcaSessionIdOrHandle(args.coordinatorHandle, args.db),
    coordinatedFrom: args.db.peerRuns.getPeerRun(args.runId)?.home_label,
    // Its mailbox stays keyed by the handle; its commands name its Orca session ID, which binds to it.
    workerHandle:
      structuredSession && isOrcaSessionId(structuredSession.identity.sessionId)
        ? formatOrcaSessionAddress(canonicalOrcaSessionId(structuredSession.identity.sessionId))
        : chat
          ? formatOrcaSessionAddress(chat)
          : terminalHandle,
    devMode: args.devMode,
    ...cliTarget,
    unreadMail:
      args.db.directMail.getLatestUnreadMessageSequence(`dispatch:${args.dispatchId}`) !== undefined
  }
  const preamble = buildDispatchPreamble(preambleParams)
  // A follow-up into a chat that still holds an earlier full preamble gets the short form (#45461).
  const sessionPreamble = (sessionId: string, operationId: string, fence: number) =>
    chooseSessionDispatchPreamble({
      db: args.db,
      host: getStructuredAgentSessionHost(),
      dispatchId: args.dispatchId,
      sessionId,
      operationId,
      fence,
      params: preambleParams
    })
  if (chat) {
    const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
    if (!dispatch) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Dispatch ${args.dispatchId} was not found.`
      )
    }
    const from = workerTaskSource(args)
    const delivery = await sendChatTask({
      db: args.db,
      dispatch,
      from,
      preamble: sessionPreamble
    })
    return { structuredTurnStart: chatTaskTurnStart(delivery) }
  }
  // A stop or abandon mid-delivery hands the session/terminal back: nothing more goes in.
  const assertStarting = (): void => {
    if (args.db.workerDispatches.getWorkerDispatch(args.dispatchId)?.state !== 'starting') {
      throw new Error('request_aborted')
    }
  }
  if (structuredSession) {
    // A stop that landed after the start's last wait hands the worker back, as the terminal path does.
    assertStarting()
    const delivery = await sendStructuredWorkerPreamble({
      host: structuredSession.host,
      sessionId: structuredSession.identity.sessionId,
      dispatchId: args.dispatchId,
      preamble: (operationId, fence) =>
        sessionPreamble(structuredSession.identity.sessionId, operationId, fence),
      from: workerTaskSource(args),
      admitting: assertStarting,
      ...(args.readinessTimeoutMs === undefined ? {} : { budgetMs: args.readinessTimeoutMs })
    })
    if (structuredSession.identity.agent === 'codex') {
      void nameStartedCodexChatWorker(args.db, args.dispatchId)
    }
    return {
      structuredTurnStart:
        delivery === 'accepted'
          ? { verdict: 'observed' }
          : delivery !== 'pending'
            ? {
                verdict: 'unobserved',
                agentStarting: delivery,
                reason:
                  "The worker's agent hasn't finished starting. Orca holds the task and hands it " +
                  `over once the agent is up. If the start fails, or the agent isn't up within ${agentStartCeilingText()}, ` +
                  'Orca sends an error report.'
              }
            : {
                verdict: 'unobserved',
                reason:
                  'The dispatch preamble was accepted, but the agent had not started to take it. It ' +
                  'is delivered when the agent starts; if the worker then reports, this Dispatch ' +
                  'settles normally.'
              }
    }
  }
  // A shell back at its prompt also reads as ready, so the brief needs the agent found in front.
  const startedAgent = args.launchedAgent ?? args.wokenAgent
  const briefGuard = createWorkerBriefWriteGuard(runtime, startedAgent, !!startedAgent)
  const usesBriefPointer = shouldUseWindowsDispatchBriefPointer({
    runsOnNativeWindows: cliTarget.runsOnNativeWindows
  })
  if (usesBriefPointer && cliTarget.runsInAntigravity !== undefined) {
    args.db.dispatchBriefs.recordDispatchBriefContext(args.dispatchId, {
      runsInAntigravity: cliTarget.runsInAntigravity
    })
  }
  const turn = usesBriefPointer
    ? {
        purpose: 'dispatch-brief-pointer' as const,
        body: buildWindowsDispatchBriefPointerForTarget(
          args.dispatchId,
          cliTarget,
          args.devMode,
          runtime.parts.host
        ),
        operationId: args.requestId
      }
    : {
        purpose: 'dispatch-preamble' as const,
        body: preamble,
        operationId: args.requestId
      }
  const sent = await sendGuardedWorkerBrief(
    briefGuard,
    () => mayWorkerTakeBrief(args.db.workerDispatches.getWorkerDispatch(args.dispatchId)),
    (write) =>
      sendAgentTurn({
        kind: 'terminal',
        input: runtime.parts.input,
        handle: terminalHandle,
        ...write,
        // Its receipt names a withheld Enter, so the coordinator is told why the brief waits.
        withholdSubmitOnDialog: true,
        refuseComposerDraft: !args.launchedAgent,
        expectedBinding: args.reusedProcess,
        assertContinuation: args.bindReusedTerminal,
        turn
      })
  )
  return { prompt: sent.prompt }
}

/** The startup ceiling after which Orca fails a structured agent's start, as a person reads it. */
export function agentStartCeilingText(): string {
  const minutes = STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS / 60_000
  return Number.isInteger(minutes)
    ? `${minutes} minute${minutes === 1 ? '' : 's'}`
    : `${Math.round(STRUCTURED_AGENT_SESSION_STARTUP_CEILING_MS / 1000)} seconds`
}

function chatTaskTurnStart(delivery: ChatTaskDelivery): WorkerTurnStartObservation {
  switch (delivery) {
    case 'accepted':
      return { verdict: 'observed' }
    case 'pending':
      return {
        verdict: 'unobserved',
        reason:
          "The task was accepted, but the chat's agent had not started to take it. If the worker " +
          'then reports, this Dispatch settles normally.'
      }
    case 'queued':
      return {
        verdict: 'unobserved',
        queued: true,
        reason:
          "The task is waiting as a card in the chat's queue and is sent when the queue reaches " +
          'it. If the worker then reports, this Dispatch settles normally.'
      }
  }
}

/** Who the task is from, for a worker whose chat shows the sender. */
function workerTaskSource(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  runId: string
  taskId: string
  coordinatorHandle: string
}): AgentMessageSource {
  return dispatchTaskSource({
    db: args.db,
    dispatch: { id: args.dispatchId, run_id: args.runId, task_id: args.taskId },
    from: args.coordinatorHandle,
    senderSnapshot: (party, reported) =>
      args.runtime.parts.mail.orchestrationSenderNames.snapshotOf(party, reported)
  })
}
