// Commit Stop receipt/effects before interrupting; failed acceptance acts on nothing and retries never retarget.

import { agentSessionFailureSentence } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  refuse,
  isAgentSessionRefusalError,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionCancelResult } from '../../../../shared/agent-session/agent-session-wire'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { CommandReceiptExistsError } from '../../agent-session-journal/writing/command-receipt-transaction'
import {
  classifyJournalOpenFailure,
  isJournalWrittenByNewerOrca,
  journalOpenRefusal
} from '../../agent-session-journal/replay/journal-open-failure'
import type { JournalStopAcceptanceInput } from '../../agent-session-journal/journal-store-contracts'
import type { ChatStopTarget } from './structured-agent-session-chat-stop-target'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import type { MutationCommandReceipt } from './structured-agent-session-mutation-plans'
import { journalRowReceiptResult } from './structured-agent-session-journal-row-receipt'
import type {
  AgentSessionOperationReceipt,
  AgentSessionTurnContext
} from './structured-agent-session-turns'

/** Preserve the first committed result, including no-op; later failures answer from that receipt. */
export const STOP_COMMAND_RECEIPT: MutationCommandReceipt<AgentSessionCancelResult> = {
  binding: {
    at: 'last',
    kinds: ['tombstone', 'item'],
    answer: 'journal-row',
    absent: { kind: 'stop' }
  },
  result: (row) => (row ? journalRowReceiptResult(row, 'tombstone', 'item') : { kind: 'stop' }),
  unwritten: (value) => ({
    kind: 'no-op',
    outcome: {
      kind: 'cancel',
      cancelled: false,
      ...(value.turnId !== undefined ? { turnId: value.turnId } : {})
    }
  })
}

export function stopFailedRefusal(
  ctx: Pick<AgentSessionTurnContext, 'agent'>
): AgentSessionWireRefusal {
  const agent = isTuiAgent(ctx.agent) ? ctx.agent : undefined
  const words = agentSessionFailureSentence(
    { kind: 'stopFailed' },
    'row',
    agent ? { agentName: TUI_AGENT_DISPLAY_NAMES[agent] } : {}
  )
  return refuse(
    'agent_session_operation_invalid',
    { reason: 'stopFailed', ...(agent ? { agent } : {}) },
    `${words} Try again.`
  )
}

type Accepted<T> = { ok: true; value: T } | { ok: false; refusal: AgentSessionWireRefusal }

/** Save standalone acceptance before effects that write no row. */
export async function acceptStopTarget(ctx: AgentSessionTurnContext): Promise<Accepted<null>> {
  const receipt = stopReceipt(ctx)
  const committedBefore = receipt.isCommitted()
  try {
    await receipt.commitAlone()
  } catch (error) {
    if (!savedAnyway(ctx, receipt, committedBefore, error)) {
      return stopNotSaved(ctx, error)
    }
  }
  return { ok: true, value: null }
}

/** Atomically commit withdrawals, event and receipt; null turnId means the turn could not be read. */
export async function acceptChatStop(
  ctx: AgentSessionTurnContext,
  input: Omit<JournalStopAcceptanceInput, 'liveTurnId'>
): Promise<Accepted<{ turnId: string | null; withdrawn?: string[] }>> {
  const receipt = stopReceipt(ctx)
  const committedBefore = receipt.isCommitted()
  try {
    const accepted = await ctx.journal.acceptStop(
      {
        ...input,
        liveTurnId:
          input.event.reason === 'worker-interrupt'
            ? (input.event.turnId ?? null)
            : (await contextStructuredAgentSessionCurrentWork(ctx)).activeTurnId()
      },
      committedBefore ? undefined : receipt
    )
    return { ok: true, value: { turnId: accepted.turnId, withdrawn: accepted.withdrawn } }
  } catch (error) {
    return savedAnyway(ctx, receipt, committedBefore, error)
      ? { ok: true, value: { turnId: null } }
      : stopNotSaved(ctx, error)
  }
}

/** Accept a captured chat Stop; failed durable acceptance must leave the agent running. */
export async function acceptCapturedChatStop(
  ctx: AgentSessionTurnContext,
  target: ChatStopTarget,
  callerKey: string,
  settlesOtherWork: boolean,
  workerInterrupt?: true
): Promise<Accepted<{ settled: boolean; turnId: string | null }>> {
  if (workerInterrupt) {
    const accepted = await acceptChatStop(ctx, {
      event: {
        reason: 'worker-interrupt',
        caller: callerKey,
        ...(target.turnId !== null ? { turnId: target.turnId } : {})
      },
      fence: ctx.fence
    })
    return accepted.ok
      ? { ok: true, value: { settled: settlesOtherWork, turnId: accepted.value.turnId } }
      : accepted
  }
  if (!target.marks) {
    const accepted = await acceptStopTarget(ctx)
    return accepted.ok ? { ok: true, value: { settled: false, turnId: null } } : accepted
  }
  const sinceStop = (await ctx.journal.queuedMessages.userStopInForce())?.sequence
  const handed = (
    await ctx.journal.reads.input({ kind: 'recoverable-submissions' })
  ).submissions.some(
    (entry) =>
      entry.fence === ctx.fence &&
      (entry.handoverRecorded !== true || entry.handedOverAt !== undefined) &&
      (entry.dispatchState === 'pending' ||
        (entry.dispatchState === 'unknown' && !entry.recovered)) &&
      (sinceStop === undefined || (entry.submittedSequence ?? -1) > sinceStop)
  )
  const accepted = await acceptChatStop(ctx, {
    event: {
      reason: 'user-stop',
      caller: callerKey,
      ...(target.eventTurnId !== null ? { turnId: target.eventTurnId } : {})
    },
    fence: ctx.fence
  })
  return accepted.ok
    ? {
        ok: true,
        value: {
          settled:
            (accepted.value.withdrawn?.length ?? (target.queued ? 1 : 0)) > 0 ||
            handed ||
            settlesOtherWork,
          turnId: accepted.value.turnId
        }
      }
    : accepted
}

/** Post-COMMIT fold failure cannot undo acceptance; act on the saved capture. */
function savedAnyway(
  ctx: AgentSessionTurnContext,
  receipt: AgentSessionOperationReceipt,
  committedBefore: boolean,
  error: unknown
): boolean {
  if (committedBefore || !receipt.isCommitted()) {
    return false
  }
  ctx.logger.warn('a Stop was saved, then its write failed; it acts on what it saved', {
    scope: 'stop-acceptance',
    sessionId: ctx.sessionId,
    error
  })
  return true
}

function stopReceipt(ctx: AgentSessionTurnContext): AgentSessionOperationReceipt {
  if (!ctx.operationReceipt) {
    throw new Error('a Stop is accepted only through its command receipt')
  }
  return ctx.operationReceipt
}

export function cardCancelNotSavedRefusal(): AgentSessionWireRefusal {
  return refuse(
    'agent_session_operation_invalid',
    { reason: 'cancelNotSaved' },
    `${AGENT_SESSION_WRITE_NOTICE_COPY.cancelNotSaved} ${AGENT_SESSION_WRITE_NOTICE_COPY.tryAgain}`
  )
}

/** Failed save interrupts nothing; an earlier committed receipt answers competing retries. */
export function stopNotSaved(
  ctx: Pick<AgentSessionTurnContext, 'agent' | 'logger' | 'sessionId'>,
  error: unknown,
  notSaved: { log: string; refusal: () => AgentSessionWireRefusal } = {
    log: 'saving a Stop failed; the agent was not interrupted',
    refusal: () => stopFailedRefusal(ctx)
  }
): Accepted<never> {
  if (error instanceof CommandReceiptExistsError) {
    throw error
  }
  ctx.logger.warn(notSaved.log, {
    scope: 'stop-acceptance',
    sessionId: ctx.sessionId,
    error
  })
  // Match journal-open refusals for corruption, newer data and typed journal errors.
  if (
    isAgentSessionRefusalError(error) ||
    classifyJournalOpenFailure(error) === 'journalCorrupt' ||
    isJournalWrittenByNewerOrca(error)
  ) {
    return { ok: false, refusal: journalOpenRefusal(error) }
  }
  return { ok: false, refusal: notSaved.refusal() }
}
