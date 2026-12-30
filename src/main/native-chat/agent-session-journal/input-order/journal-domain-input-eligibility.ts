import { decodePersistedAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isReadableAgentSessionStoreRecord } from '../../../runtime/agent-session/records/agent-session-store-row-rules'
import type {
  JournalCurrentWorkAuthority,
  JournalObserverResult
} from '../status/journal-observer-read'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { readJournalSqlCurrentWork } from '../current-work/journal-sql-current-work'
import {
  nextJournalDomainQueueCard,
  type JournalDomainQueuePick,
  type JournalQueuePicks
} from '../submissions/journal-domain-submission-consume'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalSqlQueueFacts } from '../store/journal-sql-queued-messages'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'

const MAX_OWED_MAIL_STEERS = 32

/** Send, automatic claim and publication derive the same barriers from current SQL rows. */
export function journalDomainInputEligibility(
  scope: JournalSqlScope,
  authority: JournalCurrentWorkAuthority,
  context = new JournalSqlStatusContext(scope),
  work = readJournalSqlCurrentWork(context, authority)
) {
  const activeTurn = work.activeTurn()
  const record = journalDomainInputRecord(scope, context)
  const prompts = [...context.select({ kind: 'pending-prompts' })].flatMap(({ item }) => {
    const displayed = work.isCurrentItem(item.itemId) ? context.displayed(item.itemId) : null
    return displayed ? [displayed] : []
  })
  return {
    blocked: journalDomainInputRecordBlocked(record),
    record,
    context,
    work,
    prompts,
    pending: context.firstQueuedInput(),
    handover: [...context.enteredSubmissions()].filter((send) => work.owesSend(send)),
    activeTurnId: activeTurn?.turnId,
    activeTurnItemId: activeTurn?.item.itemId
  }
}

function journalDomainInputRecord(scope: JournalSqlScope, context: JournalSqlStatusContext) {
  const row =
    context.inputHead ??
    scope.db
      .prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
      .get(scope.sessionId)
  const saved = row?.record_json == null ? null : scope.decode<unknown>(row.record_json)
  if (row?.record_json != null && !isReadableAgentSessionStoreRecord(scope.sessionId, saved)) {
    throw new Error('input admission requires a readable session record')
  }
  return isReadableAgentSessionStoreRecord(scope.sessionId, saved)
    ? decodePersistedAgentSessionRecord(saved).record
    : null
}

function journalDomainInputRecordBlocked(record: ReturnType<typeof journalDomainInputRecord>) {
  return (
    !record || record.rewind?.phase === 'prepared' || record.rewind?.phase === 'provider-succeeded'
  )
}

/** A validated work answer already owns prompt, handover and active-turn policy. */
export function journalDomainResolvedInputEligibility(
  context: JournalSqlStatusContext,
  work: JournalObserverResult['work']
) {
  const record = journalDomainInputRecord(context.scope, context)
  return {
    blocked: journalDomainInputRecordBlocked(record),
    record,
    context,
    prompts: work.actionablePrompts,
    pending: context.firstQueuedInput(),
    handover: work.owedEnteredSubmissions,
    activeTurnId: work.activeTurn?.turnId,
    activeTurnItemId: work.activeTurn?.item.itemId
  }
}

/** Claude and Codex take every waiting message in at their next step, so other agents' messages
 *  the agent has not taken in yet never hold the next mail card, up to a bound below the smallest
 *  provider's limit on sends awaiting their echo. An agent that takes any send now while others
 *  are unread lets a person's sends join too. */
function owedSendsJoin(owed: readonly AgentJournalSubmission[], anySender: boolean): boolean {
  return (
    owed.length < MAX_OWED_MAIL_STEERS &&
    (anySender ||
      owed.every((send) => send.source?.kind === 'agent' && send.queuedMessageId !== undefined))
  )
}

/** Whether this send is a notice, not a Task, handed to the turn still running. One that itself
 *  opened the turn may already be read: cutting it would put it back and deliver it twice. */
function isMailNoticeInTurn(
  context: JournalSqlStatusContext,
  send: AgentJournalSubmission,
  activeTurnItemId: string | undefined
): boolean {
  const item = context.item(agentJournalSubmissionKey(send.clientMessageId))
  return (
    item?.body.kind === 'message' &&
    orchestrationMailNotice(item.body.from) !== null &&
    item.turnScope?.kind === 'turn' &&
    item.turnScope.turnItemId === activeTurnItemId
  )
}

export function selectJournalEligibleQueueCard(
  scope: JournalSqlScope,
  authority: JournalCurrentWorkAuthority,
  now: number,
  facts: JournalSqlQueueFacts,
  allowSteer: boolean,
  resolved?: Omit<ReturnType<typeof journalDomainInputEligibility>, 'work'>,
  childAcceptsInput = true,
  mailJoinsTurn: boolean | 'urgent' = true,
  picks?: JournalQueuePicks,
  takesSendNow: boolean | 'past-mail' = false,
  queueBoundary?: 'drain' | 'hold',
  cardJoinsTurn?: (
    card: QueuedMessageRow,
    chat: ReturnType<typeof journalDomainInputRecord>
  ) => boolean
): JournalDomainQueuePick & {
  steer: boolean
  command: boolean
  /** The chat's record, read in the same transaction as the card. */
  chat?: ReturnType<typeof journalDomainInputRecord>
} {
  const state = resolved ?? journalDomainInputEligibility(scope, authority)
  const none = { kind: 'selected' as const, card: null, steer: false, command: false }
  const steer = state.activeTurnId !== undefined
  if (state.blocked || state.prompts.length > 0 || state.pending || (steer && !allowSteer)) {
    return none
  }
  const owed = state.handover.length > 0
  const anySender = takesSendNow === true
  const mailOnly = owed && !anySender
  // Earlier mail used to stop selection here; a child that cannot take input yet still does.
  if (owed && !(steer && childAcceptsInput && owedSendsJoin(state.handover, anySender))) {
    return none
  }
  return {
    ...nextJournalDomainQueueCard(
      scope.db,
      scope,
      {
        ...facts,
        now,
        steer,
        activeTurnItemId: state.activeTurnItemId,
        automatic: true,
        mailOnly,
        personPastMail:
          takesSendNow === 'past-mail' &&
          state.handover.every((send) =>
            isMailNoticeInTurn(state.context, send, state.activeTurnItemId)
          ),
        mailJoinsTurn,
        // Gate boundary drain on !owed so a second follow-up cannot claim while the first is in handover.
        ...(queueBoundary
          ? {
              queueBoundary: owed ? ('hold' as const) : queueBoundary,
              cardJoinsTurn: (card) => cardJoinsTurn?.(card, state.record) !== false
            }
          : {}),
        ...(picks ? { picks } : {})
      },
      state.context.inputHead
    ),
    steer,
    chat: state.record,
    command: state.activeTurnId?.startsWith('compact:') === true
  }
}
