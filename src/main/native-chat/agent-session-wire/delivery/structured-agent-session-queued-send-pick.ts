import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  refuse,
  refuseUnclassified,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isExternalStagedTarget } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import {
  isExplicitQueuedSwitchPick,
  queuedForSavedAgent,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'
import { markPickedSteer } from '../providers/structured-agent-session-dispatch-input'
import { queuedSendOptions } from './structured-agent-session-queued-send-options'
import { assertUpdateAllowsSend } from '../termination/structured-agent-session-update-admission'
import {
  captureCodexSteeringInputs,
  codexChoicesDifferFromOpeningSends,
  codexSteerNeedsNewTurn
} from '../options/structured-agent-session-message-options'
import { codexRunningTurnOptions } from '../../../../shared/agent-session/options/codex-message-compiler'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { QUEUE_BATCH_BLOCK_COPY } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { providerDisplayName } from '../operations/structured-agent-session-provider-handoff'
import {
  sessionProviderSwitchOwedWorkBlock,
  type ProviderSwitchOwedWorkBlock
} from '../operations/structured-agent-session-provider-switch-commit'
import type {
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostDeps
} from '../host/structured-agent-session-host-types'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import {
  interruptStructuredSessionTurn,
  structuredSessionSupportsTurnInterrupt
} from '../operations/structured-agent-session-turn-interrupt'

/** Saved default target agent when unpicked messages in this chat follow the bot default. */
export function recordSavedTargetAgent(
  record: AgentSessionRecord | null,
  resolveDefaultTargetSelection?: StructuredAgentSessionHostDeps['resolveDefaultTargetSelection']
): StructuredAgentId | undefined {
  if (
    !record ||
    (!isBotGroupMemberSession(record.sessionId) &&
      record.stagedTargetSelection !== undefined &&
      !isExternalStagedTarget(record.stagedTargetSelection))
  ) {
    return undefined
  }
  return resolveDefaultTargetSelection?.(record)?.agent
}

/** Target agent a queued card would dispatch to, including an implicit saved-agent follow. */
export function queuedCardTargetAgent(
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  picksApply: boolean,
  resolveDefaultTargetSelection?: StructuredAgentSessionHostDeps['resolveDefaultTargetSelection']
): StructuredAgentId | undefined {
  if (!picksApply || !record) {
    return undefined
  }
  if (row.targetSelection) {
    return row.targetSelection.agent
  }
  return queuedForSavedAgent(row)
    ? recordSavedTargetAgent(record, resolveDefaultTargetSelection)
    : undefined
}

/** Whether a manual Send must switch agents first, exactly as the queue would at dispatch. */
export function queuedCardPicksOtherAgent(
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  picksApply: boolean,
  resolveDefaultTargetSelection?: StructuredAgentSessionHostDeps['resolveDefaultTargetSelection']
): boolean {
  const targetAgent = queuedCardTargetAgent(record, row, picksApply, resolveDefaultTargetSelection)
  return Boolean(targetAgent && record && targetAgent !== record.provider)
}

/** Whether a turn runs, or a send already entered will open one. */
export function queuedSendBusy(
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>
): boolean {
  return work.activeTurnId() !== null || work.queueState().owedEnteredSubmissions.length > 0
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
  picksOtherAgent: boolean,
  joinedOptions?: AgentSessionExecutionOptions
): Promise<boolean> {
  const busy = queuedSendBusy(work)
  if (picksOtherAgent) {
    return busy
  }
  return (
    busy &&
    !canSteerStructuredQueuedMessage(
      {
        record,
        work,
        child: context.sessions.get(sessionId)?.child,
        stopping: await context.readStopping(sessionId),
        adapter: context.deps.adapter
      },
      row,
      joinedOptions
    )
  )
}

export function callerReadsAgentRefusal(
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>,
  { targetSelection }: Pick<QueuedMessageRow, 'targetSelection'>,
  resolvedAgent?: StructuredAgentId
): AgentSessionWireRefusal | null {
  const agent = targetSelection?.agent ?? resolvedAgent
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

/** Why a manual Send of a pick can't go: unsupported device, open worker task (for implicit
 *  switches), or background child work still owed on the outgoing agent. */
async function queuedSendPickRefusal(
  context: StructuredAgentSessionMutationContext,
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>,
  sessionId: string,
  row: QueuedMessageRow,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  targetAgent?: StructuredAgentId
): Promise<AgentSessionWireRefusal | null> {
  const deviceRefusal = callerReadsAgentRefusal(caller, row, targetAgent)
  if (deviceRefusal) {
    return deviceRefusal
  }
  const allowOpenWorkerTask = isExplicitQueuedSwitchPick(row)
  const busy = queuedSendBusy(work)
  if (busy && allowOpenWorkerTask) {
    return null
  }
  // Check open worker tasks even while busy so manual Send never interrupts a turn for a blocked switch.
  const block = await sessionProviderSwitchOwedWorkBlock(
    context,
    sessionId,
    context.sessions.get(sessionId),
    { skipChildWork: busy, allowOpenWorkerTask }
  )
  return block ? owedSwitchWorkRefusal(block) : null
}

/** Guard Send all when Run 0 switches agents so handover never strands a pending submission. */
export async function queuedSendAllPickRefusal(
  context: StructuredAgentSessionMutationContext,
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>,
  sessionId: string,
  firstRow: QueuedMessageRow,
  targetAgent?: StructuredAgentId
): Promise<AgentSessionWireRefusal | null> {
  const deviceRefusal = callerReadsAgentRefusal(caller, firstRow, targetAgent)
  if (deviceRefusal) {
    return deviceRefusal
  }
  const block = await sessionProviderSwitchOwedWorkBlock(
    context,
    sessionId,
    context.sessions.get(sessionId),
    { allowOpenWorkerTask: isExplicitQueuedSwitchPick(firstRow) }
  )
  return block ? owedSwitchWorkRefusal(block) : null
}

/** How the chat could take this card now, read without changing it. `join`: on the running turn's
 *  settings, not its own. */
export async function queuedCardFit(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  record: AgentSessionRecord | null,
  row: QueuedMessageRow,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  picksOtherAgent: boolean,
  picksApply: boolean
): Promise<{
  kind: 'send' | 'join' | 'wait' | 'new-turn'
  options?: Record<string, string>
  targetSelection?: QueuedMessageRow['targetSelection']
}> {
  const returned = row.state === 'returned'
  const options = queuedSendOptions(context, record, row, picksOtherAgent, picksApply)
  const pick = picksApply ? row.targetSelection : undefined
  const targetSelection =
    returned && !picksOtherAgent && pick && options ? { ...pick, options } : pick
  const sent = { options, targetSelection }
  const sentRow = returned
    ? { ...row, ...(options && { options }), ...(targetSelection && { targetSelection }) }
    : row
  const child = context.sessions.get(sessionId)?.child
  const needsNewTurn =
    !picksOtherAgent &&
    (await codexSteerNeedsNewTurn(record, options, child, async () => work, context.deps.adapter))
  if (needsNewTurn) {
    const joinedOptions =
      !returned && record && child
        ? codexRunningTurnOptions(captureCodexSteeringInputs(context.deps, record, child), options)
        : null
    const joins =
      joinedOptions &&
      !(await queuedSendWaits(context, sessionId, record, work, row, false, joinedOptions))
    return { kind: joins ? 'join' : 'new-turn', ...sent }
  }
  // A card choosing other settings than an opening turn's waits for the drain; a Retry can't wait.
  const turnOpening =
    !picksOtherAgent &&
    !returned &&
    record?.provider === 'codex' &&
    work.activeTurnId() === null &&
    codexChoicesDifferFromOpeningSends(record, options, work.queueState().owedSendingSubmissions)
  const waits =
    turnOpening ||
    (await queuedSendWaits(context, sessionId, record, work, sentRow, picksOtherAgent))
  return { kind: waits ? 'wait' : 'send', ...sent }
}

/** Only a returned message follows the staged switch on Retry. Commands act on the current chat. */
export async function prepareQueuedSendDispatch(args: {
  context: StructuredAgentSessionMutationContext
  caller: Pick<StructuredAgentSessionCaller, 'readsAgent'>
  sessionId: string
  record: AgentSessionRecord | null
  row: QueuedMessageRow
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>
  journal: SqlAgentSessionJournal
  submissionId: string
}): Promise<
  | { kind: 'refused'; refusal: AgentSessionWireRefusal }
  | { kind: 'wait'; card: QueuedMessageRow; interruptTurnId: string | null }
  | {
      kind: 'send'
      switchesAgent: boolean
      options?: Record<string, string>
      targetSelection?: QueuedMessageRow['targetSelection']
    }
> {
  const { context, caller, sessionId, record, row, work, journal, submissionId } = args
  const picksApply =
    !row.body.command &&
    (context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())
  const returned = row.state === 'returned'
  const retargeted =
    picksApply && returned && record?.stagedTargetSelection
      ? { ...row, targetSelection: record.stagedTargetSelection }
      : row
  const targetAgent = queuedCardTargetAgent(
    record,
    retargeted,
    picksApply,
    context.deps.resolveDefaultTargetSelection
  )
  const picksOtherAgent = Boolean(targetAgent && record && targetAgent !== record.provider)
  const refusal = picksOtherAgent
    ? await queuedSendPickRefusal(context, caller, sessionId, retargeted, work, targetAgent)
    : null
  if (refusal) {
    return { kind: 'refused', refusal }
  }
  const { kind, options, targetSelection } = await queuedCardFit(
    context,
    sessionId,
    record,
    retargeted,
    work,
    picksOtherAgent,
    picksApply
  )
  if (kind === 'join') {
    markPickedSteer(journal, submissionId)
  } else if (kind !== 'send') {
    assertUpdateAllowsSend(context, sessionId, picksOtherAgent)
    // queue-steer leaves a returned card as it is, so a waiting Retry would do nothing.
    if (returned) {
      return {
        kind: 'refused',
        refusal: refuseUnclassified(
          'agent_session_operation_invalid',
          'Send this message again once the current turn ends.'
        )
      }
    }
    if (kind === 'new-turn') {
      // Release any hold so the drain sends it after the turn; reuse Send all's translated words.
      await journal.queuedMessages.steerWhenReady(row.messageId, true)
      return {
        kind: 'refused',
        refusal: refuseUnclassified(
          'agent_session_operation_invalid',
          QUEUE_BATCH_BLOCK_COPY.settings
        )
      }
    }
    const card =
      (await journal.queuedMessages.steerWhenReady(row.messageId, picksOtherAgent)) ?? row
    const interruptTurnId = await turnToInterrupt(journal, row, picksOtherAgent, work)
    return { kind: 'wait', card, interruptTurnId }
  }
  return { kind: 'send', options, targetSelection, switchesAgent: picksOtherAgent }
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
