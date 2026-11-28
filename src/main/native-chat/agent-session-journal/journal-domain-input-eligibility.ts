import { decodePersistedAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isReadableAgentSessionStoreRecord } from '../../runtime/agent-session/records/agent-session-store-row-rules'
import type { JournalCurrentWorkAuthority, JournalObserverResult } from './journal-observer-read'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlCurrentWork } from './journal-sql-current-work'
import {
  nextJournalDomainQueueCard,
  type JournalDomainQueuePick
} from './journal-domain-submission-consume'
import type { JournalSqlScope } from './journal-sql-scope'
import type { JournalSqlQueueFacts } from './journal-sql-queued-messages'
import type { AgentJournalSubmission } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { journalSqlTurnIsMemorySave } from './journal-sql-memory-save-turn'

const MAX_OWED_MAIL_STEERS = 32

/** The running turn is Orca's memory save, by that turn's own opener (never merely the newest one). */
function activeTurnIsMemorySave(
  scope: JournalSqlScope,
  active: { item: AgentJournalRenderItem } | null | undefined
): boolean {
  if (!active) {
    return false
  }
  const turn = readAgentJournalTurn(active.item.body)
  return (
    turn !== null && journalSqlTurnIsMemorySave(scope.db, scope.prefix, active.item.itemId, turn)
  )
}

/** Send, automatic claim and publication derive the same barriers from current SQL rows. */
export function journalDomainInputEligibility(
  scope: JournalSqlScope,
  authority: JournalCurrentWorkAuthority,
  context = new JournalSqlStatusContext(scope),
  work = readJournalSqlCurrentWork(context, authority)
) {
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
    activeTurnId: work.activeTurn()?.turnId,
    // Read only for a turn something could steer into.
    exclusiveTurn: () => activeTurnIsMemorySave(scope, work.activeTurn())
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
    exclusiveTurn: () => activeTurnIsMemorySave(context.scope, work.activeTurn)
  }
}

/** Claude and Codex take every waiting message in at their next step, so other agents' messages
 *  the agent has not taken in yet never hold the next mail card, up to a bound below the smallest
 *  provider's limit on sends awaiting their echo. */
function owedSendsAreFromAgents(owed: readonly AgentJournalSubmission[]): boolean {
  return (
    owed.length < MAX_OWED_MAIL_STEERS &&
    owed.every((send) => send.source?.kind === 'agent' && send.queuedMessageId !== undefined)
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
  mailJoinsTurn = true
): JournalDomainQueuePick & { steer: boolean; command: boolean } {
  const state = resolved ?? journalDomainInputEligibility(scope, authority)
  const none = { kind: 'selected' as const, card: null, steer: false, command: false }
  const steer = state.activeTurnId !== undefined
  if (state.blocked || state.prompts.length > 0 || state.pending || (steer && !allowSteer)) {
    return none
  }
  // Orca's memory save has the chat to itself: nothing joins it, mail and connectors included.
  if (steer && state.exclusiveTurn()) {
    return none
  }
  const mailOnly = state.handover.length > 0
  // Earlier mail used to stop selection here; a child that cannot take input yet still does.
  if (mailOnly && !(steer && childAcceptsInput && owedSendsAreFromAgents(state.handover))) {
    return none
  }
  return {
    ...nextJournalDomainQueueCard(
      scope.db,
      scope,
      {
        reopenFloor: facts.reopenFloor,
        now,
        steer,
        automatic: true,
        mail: facts.mail,
        mailOnly,
        mailJoinsTurn
      },
      state.context.inputHead
    ),
    steer,
    command: state.activeTurnId?.startsWith('compact:') === true
  }
}
