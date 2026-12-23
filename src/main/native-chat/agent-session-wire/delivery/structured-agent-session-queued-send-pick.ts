import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  refuse,
  refuseUnclassified,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import { readAgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  journalDomainAdmittedPersonal,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { queuedCardTurnOptions } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'
import { assertUpdateAllowsSend } from '../termination/structured-agent-session-update-admission'
import {
  codexChoicesDifferFromOpeningSends,
  prepareCodexSteer
} from '../options/structured-agent-session-message-options'
import { QUEUE_BATCH_BLOCK_COPY } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  filterSupportedSwitchOptions,
  providerDisplayName
} from '../operations/structured-agent-session-provider-handoff'
import {
  sessionProviderSwitchOwedWorkBlock,
  type ProviderSwitchOwedWorkBlock
} from '../operations/structured-agent-session-provider-switch-commit'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import {
  interruptStructuredSessionTurn,
  structuredSessionSupportsTurnInterrupt
} from '../operations/structured-agent-session-turn-interrupt'

/** Whether a manual Send must switch agents first, exactly as the queue would at dispatch. */
export function queuedCardPicksOtherAgent(
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  picksApply: boolean
): boolean {
  return Boolean(
    picksApply && row.targetSelection && record && row.targetSelection.agent !== record.provider
  )
}

/** A manual Send that can't hand over now stays a card. Work that can't take input yet (starting,
 *  stopping) gets it as a steer, which the drain requeues if its Codex turn opens with other
 *  settings; a card picked for another agent never steers, and switches once the turn ends. */
async function queuedSendWaits(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  record: AgentSessionRecord | null,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  row: QueuedMessageRow,
  picksOtherAgent: boolean
): Promise<boolean> {
  const busy = work.activeTurnId() !== null || work.queueState().owedEnteredSubmissions.length > 0
  if (!busy || picksOtherAgent) {
    return busy
  }
  return !canSteerStructuredQueuedMessage(
    {
      record,
      work,
      child: context.sessions.get(sessionId)?.child,
      stopping: await context.readStopping(sessionId),
      adapter: context.deps.adapter
    },
    row
  )
}

function callerReadsAgentRefusal(
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>,
  row: QueuedMessageRow
): AgentSessionWireRefusal | null {
  const agent = row.targetSelection?.agent
  if (agent && caller.readsAgent?.(agent) === false) {
    const label = tuiAgentDisplayName(agent) ?? providerDisplayName(agent)
    return refuseUnclassified(
      'agent_session_operation_invalid',
      `This device can't use ${label}. Send this message from a device that can.`
    )
  }
  return null
}

function owedSwitchWorkRefusal(block: ProviderSwitchOwedWorkBlock): AgentSessionWireRefusal {
  return block === 'workerTaskOpen'
    ? refuse(
        'agent_session_operation_invalid',
        { reason: 'workerTaskOpen' },
        `${AGENT_SESSION_WRITE_NOTICE_COPY.workerTaskOpen} ${AGENT_SESSION_WRITE_NOTICE_COPY.waitForWorkerTask}`
      )
    : refuse(
        'agent_session_operation_invalid',
        { reason: 'backgroundTasksRunning' },
        `${AGENT_SESSION_WRITE_NOTICE_COPY.backgroundTasksRunning} ${AGENT_SESSION_WRITE_NOTICE_COPY.waitForBackgroundTasks}`
      )
}

/** Why a manual Send of a pick can't go: unsupported device, open worker task, or background
 *  child work still owed on the outgoing agent. */
async function queuedSendPickRefusal(
  context: StructuredAgentSessionMutationContext,
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>,
  sessionId: string,
  row: QueuedMessageRow,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>
): Promise<AgentSessionWireRefusal | null> {
  const deviceRefusal = callerReadsAgentRefusal(caller, row)
  if (deviceRefusal) {
    return deviceRefusal
  }
  const busy = work.activeTurnId() !== null || work.queueState().owedEnteredSubmissions.length > 0
  // Check open worker tasks even while busy so manual Send never interrupts a turn for a blocked switch.
  const block = await sessionProviderSwitchOwedWorkBlock(
    context,
    sessionId,
    context.sessions.get(sessionId),
    { skipChildWork: busy }
  )
  return block ? owedSwitchWorkRefusal(block) : null
}

/** Guard Send all when Run 0 switches agents so handover never strands a pending submission. */
export async function queuedSendAllPickRefusal(
  context: StructuredAgentSessionMutationContext,
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>,
  sessionId: string,
  firstRow: QueuedMessageRow
): Promise<AgentSessionWireRefusal | null> {
  const deviceRefusal = callerReadsAgentRefusal(caller, firstRow)
  if (deviceRefusal) {
    return deviceRefusal
  }
  const block = await sessionProviderSwitchOwedWorkBlock(
    context,
    sessionId,
    context.sessions.get(sessionId)
  )
  return block ? owedSwitchWorkRefusal(block) : null
}

/** A manual Send's options: a pick's own, filtered for its agent, when Send switches to it;
 *  otherwise the card's turn options, as the queue reads them. A returned card's Retry takes the
 *  session's model and effort together, since a stale effort may not fit the new model. */
function queuedSendOptions(
  context: StructuredAgentSessionMutationContext,
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  picksOtherAgent: boolean,
  picksApply: boolean
): Record<string, string> | undefined {
  if (picksOtherAgent && row.targetSelection) {
    return filterSupportedSwitchOptions(
      context.deps.agents,
      row.targetSelection.agent,
      row.targetSelection.options
    )
  }
  // Main's one reader for a card's turn options (#56454), as claim and steer use it.
  const base = queuedCardTurnOptions(row, picksApply, record ?? undefined)
  const session = record?.options
  const followsSession =
    row.state === 'returned' &&
    (Boolean(session?.model) ||
      readAgentSessionFailureFact(row.returnedRejection)?.kind === 'modelUnavailable')
  if (!followsSession) {
    return base
  }
  const { model: _model, effort: _effort, ...rest } = base ?? {}
  const next: Record<string, string> = {
    ...rest,
    ...(session?.model ? { model: session.model } : {}),
    ...(session?.effort ? { effort: session.effort } : {})
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/** Resolves a manual queued Send/Retry to a refusal, a wait behind the running turn, or a send.
 *  Only a returned card's Retry follows a staged agent switch: a returned card never waits behind
 *  a turn, so the switch can't end one without the card saying so. */
export async function prepareQueuedSendDispatch(args: {
  context: StructuredAgentSessionMutationContext
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>
  sessionId: string
  record: AgentSessionRecord | null
  row: QueuedMessageRow
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>
  journal: Pick<SqlAgentSessionJournal, 'queuedMessages'>
}): Promise<
  | { kind: 'refused'; refusal: AgentSessionWireRefusal }
  | { kind: 'wait'; card: QueuedMessageRow; interruptTurnId: string | null }
  | {
      kind: 'send'
      rollback?: () => Promise<void>
      switchesAgent: boolean
      options?: Record<string, string>
      targetSelection?: QueuedMessageRow['targetSelection']
    }
> {
  const { context, caller, sessionId, record, row, work, journal } = args
  const picksApply =
    context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
  const returned = row.state === 'returned'
  const retargeted =
    picksApply && returned && record?.stagedTargetSelection
      ? { ...row, targetSelection: record.stagedTargetSelection }
      : row
  const switchesAgent = queuedCardPicksOtherAgent(record, retargeted, picksApply)
  if (switchesAgent) {
    const refusal = await queuedSendPickRefusal(context, caller, sessionId, retargeted, work)
    if (refusal) {
      return { kind: 'refused', refusal }
    }
  }
  const options = queuedSendOptions(context, record, retargeted, switchesAgent, picksApply)
  const pick = picksApply ? retargeted.targetSelection : undefined
  const targetSelection =
    returned && !switchesAgent && pick && options ? { ...pick, options } : pick
  const sentRow = returned
    ? { ...retargeted, ...(options && { options }), ...(targetSelection && { targetSelection }) }
    : row
  // Avoid changing the running tier when an update already blocks this send.
  assertUpdateAllowsSend(context, sessionId, switchesAgent)
  const { needsNewTurn, rollback } = switchesAgent
    ? { needsNewTurn: false, rollback: undefined }
    : await prepareCodexSteer(
        record,
        options,
        context.sessions.get(sessionId)?.child,
        async () => work,
        context,
        !returned && journalDomainAdmittedPersonal(row),
        row.steerIntoTurnItemId
      )
  // A card choosing other settings than an opening turn's waits for the drain; a Retry can't wait.
  const turnOpening =
    !switchesAgent &&
    !returned &&
    record?.provider === 'codex' &&
    work.activeTurnId() === null &&
    codexChoicesDifferFromOpeningSends(record, options, work.queueState().owedSendingSubmissions)
  let send = false
  try {
    send =
      !needsNewTurn &&
      !turnOpening &&
      !(await queuedSendWaits(context, sessionId, record, work, sentRow, switchesAgent))
  } finally {
    if (!send) {
      await rollback?.()
    }
  }
  if (send) {
    return { kind: 'send', options, targetSelection, switchesAgent, rollback }
  }
  assertUpdateAllowsSend(context, sessionId, switchesAgent)
  if (returned || needsNewTurn) {
    // Release holds for the drain after this turn. A returned card must stay available for Retry.
    if (!returned) {
      await journal.queuedMessages.steerWhenReady(row.messageId, true)
    }
    const message = returned
      ? 'Send this message again once the current turn ends.'
      : QUEUE_BATCH_BLOCK_COPY.settings
    const refusal = refuseUnclassified('agent_session_operation_invalid', message)
    return { kind: 'refused', refusal }
  }
  const card = (await journal.queuedMessages.steerWhenReady(row.messageId, switchesAgent)) ?? row
  const interruptTurnId = await turnToInterrupt(journal, row, switchesAgent, work)
  return { kind: 'wait', card, interruptTurnId }
}

/** The running turn a pick may end: only when the drain would hand this card over next. */
async function turnToInterrupt(
  journal: Pick<SqlAgentSessionJournal, 'queuedMessages'>,
  row: QueuedMessageRow,
  picksOtherAgent: boolean,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>
): Promise<string | null> {
  if (!picksOtherAgent || work.queueState().owedEnteredSubmissions.length > 0) {
    return null
  }
  const next = await journal.queuedMessages.nextInputCard()
  return next?.messageId === row.messageId ? work.activeTurnId() : null
}

/** A turn-only interrupt writes no Stop, so no pause holds the pick once the turn ends. */
export function interruptTurnForPick(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  turnId: string | null
): void {
  const { store, adapter, logger } = context.deps
  if (turnId === null || !structuredSessionSupportsTurnInterrupt(store, adapter, sessionId)) {
    return
  }
  void interruptStructuredSessionTurn({
    sessions: context.sessions,
    adapter,
    // The turn is named, so its current work is never read.
    currentWork: async () => null,
    sessionId,
    turnId
  }).then(
    // Refused, the card keeps its place and its button, and still goes when the turn ends.
    (outcome) => {
      if (!outcome.cancelled && !outcome.refusal?.turnNotRunning) {
        logger.warn('the agent refused to interrupt its turn for a picked card', {
          scope: 'queued-send',
          sessionId,
          // Flags only: a provider's own words can carry secrets.
          turnMayOpen: outcome.refusal?.turnMayOpen === true
        })
      }
    },
    (error: unknown) =>
      logger.warn('interrupting the turn for a picked card failed', {
        scope: 'queued-send',
        sessionId,
        // The name only: a provider's exit message can carry its output.
        error: error instanceof Error ? error.name : typeof error
      })
  )
}
