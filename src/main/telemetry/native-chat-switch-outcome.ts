// The first time each UTC day a person sends to another agent, whether that agent answered. Live only: a restart loses it.
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentToAgentKind } from '../../shared/agent-status/identity/agent-kind'
import { agentTurnVerdict } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { readAgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalTurnLifecycle } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { utcDayIndex } from '../../shared/telemetry/telemetry-day'
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type { AgentSessionJournal } from '../native-chat/agent-session-journal/journal-store'
import type { JournalWriterCommit } from '../native-chat/agent-session-journal/journal-writer-changes'
import type { StructuredAgentSessionCaller } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { telemetrySettings, track } from './client'

type SwitchResult = EventProps<'native_chat_switch_outcome'>['result']
type SwitchAttempt = {
  sessionId: string
  messageId: string
  target: string
  contextMissing?: boolean
  turnItemId?: string
  replied?: boolean
  limited?: boolean
}

let attempt: SwitchAttempt | null = null
let claimedDay = -1

function finish(ended: SwitchAttempt, result: SwitchResult): void {
  if (attempt !== ended) {
    return
  }
  attempt = null
  try {
    track('native_chat_switch_outcome', {
      agent_kind: isTuiAgent(ended.target) ? tuiAgentToAgentKind(ended.target) : 'other',
      result,
      sample_rate: 0.125
    })
  } catch {
    // Telemetry must never break or delay a switch.
  }
}

export function beginChatSwitch(
  record: AgentSessionRecord | null,
  caller: StructuredAgentSessionCaller,
  messageId: string,
  target: string | undefined
): void {
  try {
    const local = caller.userClient === 'desktop' && !caller.telemetryOwnerKey
    if (!record || !target || target === record.provider || !local) {
      return
    }
    const telemetry = telemetrySettings()
    const day = utcDayIndex(Date.now())
    const claimed = day === claimedDay || day === telemetry?.chatMessageSentDays?.switch
    // A fixed eighth of installs, so successes and failures come from the same ones.
    if (claimed || !/^[01]/.test(telemetry?.installId ?? '')) {
      return
    }
    claimedDay = day
    if (attempt) {
      finish(attempt, 'unconfirmed')
    }
    attempt = { sessionId: record.sessionId, messageId, target }
  } catch {
    // Telemetry must never break or delay a switch.
  }
}

export function noteChatSwitchNotAdmitted(messageId: string): void {
  if (attempt?.messageId === messageId) {
    finish(attempt, 'not_admitted')
  }
}

/** Passes the handoff text through, noting when a chat that owes its context has none to send. */
export function noteChatSwitchContext(
  sessionId: string,
  owed: boolean,
  text: string | null
): string | null {
  if (attempt?.sessionId === sessionId) {
    attempt.contextMissing = owed && !text
  }
  return text
}

/** A switch commits only with no turn running, so the target's first new turn answers it. */
export function observeChatSwitch(
  sessionId: string,
  journal: AgentSessionJournal,
  commit: JournalWriterCommit | undefined,
  provider: () => string | undefined
): void {
  const current = attempt
  const publication = commit?.publication
  if (current?.sessionId !== sessionId || !publication) {
    return
  }
  try {
    const onTarget = provider() === current.target
    const card = publication.cards.find((entry) => entry.messageId === current.messageId)
    if (card?.state === 'withdrawn') {
      return finish(current, 'cancelled')
    }
    const dispatch = publication.promptDispatches?.find(
      (row) => (row.queuedMessageId ?? row.clientMessageId) === current.messageId
    )
    if (dispatch?.state === 'accepted' && !onTarget) {
      return finish(current, 'wrong_agent')
    }
    // A card put back in the queue runs again.
    if (dispatch?.state === 'rejected' && card?.state !== 'waiting') {
      void journal.reads.submission(dispatch.clientMessageId).then(
        (send) => finish(current, rejectedResult(send?.rejection)),
        () => finish(current, 'unconfirmed')
      )
      return
    }
    if (!onTarget) {
      return
    }
    let ended: AgentJournalTurnLifecycle | undefined
    for (const { itemId, body } of publication.items.filter(isRootAgentJournalItem)) {
      const turn = readAgentJournalTurn(body)
      if (turn && publication.insertedItemIds?.includes(itemId)) {
        current.turnItemId ??= itemId
      }
      if (turn && itemId === current.turnItemId && turn.state !== 'running') {
        ended = turn
      }
      current.replied ||= body.kind === 'message' && body.role === 'assistant'
      current.limited ||=
        body.kind === 'status' &&
        readAgentSessionFailureFact(body.failure)?.kind === 'usageLimitReached'
    }
    if (ended) {
      finish(current, turnResult(current, ended))
    }
  } catch {
    // Telemetry must never break or delay a switch.
  }
}

function rejectedResult(rejection: unknown): SwitchResult {
  const fact = readAgentSessionFailureFact(rejection)
  if (fact?.kind === 'cancelled' || fact?.kind === 'chatClosed') {
    return 'cancelled'
  }
  if (fact?.kind === 'usageLimitReached') {
    return 'usage_limit'
  }
  if (fact?.kind === 'notSignedIn') {
    return 'no_account'
  }
  if (fact?.kind === 'agentSwitchFailed') {
    return fact.agentSwitch?.cause === 'noAccount' ? 'no_account' : 'switch_refused'
  }
  return 'start_failed'
}

function turnResult(current: SwitchAttempt, turn: AgentJournalTurnLifecycle): SwitchResult {
  const verdict = agentTurnVerdict({
    state: turn.state,
    outcome: readAgentJournalTurnOutcome(turn)
  })
  if (verdict === 'success') {
    return current.contextMissing ? 'context_missing' : current.replied ? 'success' : 'no_reply'
  }
  if (verdict === 'cancellation') {
    return 'cancelled'
  }
  if (verdict === 'failure' || verdict === 'interruption') {
    return current.limited ? 'usage_limit' : 'turn_failed'
  }
  return 'unconfirmed'
}
