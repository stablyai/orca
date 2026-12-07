import { decodePersistedAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { isReadableAgentSessionStoreRecord } from '../../runtime/agent-session/records/agent-session-store-row-rules'
import type { JournalCurrentWorkAuthority, JournalObserverResult } from './journal-observer-read'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlCurrentWork } from './journal-sql-current-work'
import {
  nextJournalDomainQueueCard,
  type JournalDomainQueuePick,
  type JournalMailJoinsTurn,
  type JournalQueuePicks
} from './journal-domain-submission-consume'
import type { JournalConversationBinding } from './journal-automatic-submission'
import type { JournalSqlScope } from './journal-sql-scope'
import type { JournalSqlQueueFacts } from './journal-sql-queued-messages'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { isConversationReport } from '../../external-conversations/external-conversation-turn-opener'
import { conversationMailReadAudience } from '../../external-conversations/external-conversation-turn-state'

const MAX_OWED_MAIL_STEERS = 32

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
    activeTurnId: work.activeTurn()?.turnId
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
    activeTurnId: work.activeTurn?.turnId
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

/** The newest person's or mail's message that opened a turn, never one sent into a running turn. */
export function newestTurnOpener(context: JournalSqlStatusContext): AgentJournalRenderItem | null {
  for (const { item } of context.select({ kind: 'users', floor: 0 })) {
    if (isRootAgentJournalItem(item) && item.turnScope?.kind !== 'turn') {
      return context.displayed(item.itemId) ?? item
    }
  }
  return null
}

function resolveMailJoinsTurn(
  binding: JournalConversationBinding,
  readOpener: () => AgentJournalRenderItem | null
): JournalMailJoinsTurn {
  if (binding.deliveredOrMirrored) {
    return 'conversation'
  }
  const opener = readOpener()
  const claimed =
    opener?.body.kind === 'message' &&
    Boolean(
      opener.body.connectorClaim?.origin.some(
        (stamp) =>
          stamp.conversation.source === binding.link.source &&
          stamp.conversation.externalId === binding.link.externalId
      )
    )
  const reported =
    binding.link.bot?.kind !== 'bot-chat' && Boolean(opener && isConversationReport(opener.body))
  return conversationMailReadAudience(binding.link, claimed || reported, opener) ?? true
}

export function selectJournalEligibleQueueCard(
  scope: JournalSqlScope,
  authority: JournalCurrentWorkAuthority,
  now: number,
  facts: JournalSqlQueueFacts,
  allowSteer: boolean,
  resolved?: Omit<ReturnType<typeof journalDomainInputEligibility>, 'work'>,
  childAcceptsInput = true,
  mailJoinsTurn = true,
  picks?: JournalQueuePicks,
  conversationBinding?: JournalConversationBinding
): JournalDomainQueuePick & { steer: boolean; command: boolean } {
  const state = resolved ?? journalDomainInputEligibility(scope, authority)
  const none = { kind: 'selected' as const, card: null, steer: false, command: false }
  const steer = state.activeTurnId !== undefined
  if (state.blocked || state.prompts.length > 0 || state.pending || (steer && !allowSteer)) {
    return none
  }
  const mailOnly = state.handover.length > 0
  // Earlier mail used to stop selection here; a child that cannot take input yet still does.
  if (mailOnly && !(steer && childAcceptsInput && owedSendsAreFromAgents(state.handover))) {
    return none
  }
  const effectiveMailJoinsTurn: JournalMailJoinsTurn =
    steer && mailJoinsTurn && conversationBinding
      ? resolveMailJoinsTurn(conversationBinding, () => newestTurnOpener(state.context))
      : mailJoinsTurn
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
        mailJoinsTurn: effectiveMailJoinsTurn,
        ...(picks ? { picks } : {})
      },
      state.context.inputHead
    ),
    steer,
    command: state.activeTurnId?.startsWith('compact:') === true
  }
}
