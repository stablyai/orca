// Whether the first switch to another agent each UTC day was answered. Live only: a restart loses it.
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import { agentTurnVerdict } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { AgentSessionMutationResult } from '#shared/agent-session/agent-session-wire'
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import * as itemKey from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import * as turnRecord from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalTurnLifecycle } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { AgentSessionJournal } from '../native-chat/agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../native-chat/agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionCaller } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { isTelemetryEnabled, telemetrySettings, track } from './client'

type SwitchResult = EventProps<'native_chat_switch_outcome'>['result']
type SwitchAttempt = {
  sessionId: string
  messageId: string
  target: string
  /** The journal holds the message, so a later refusal or throw is not its end. */
  recorded?: boolean
  /** The submission handed to an agent for this message; no turn counts before it. */
  submissionId?: string
  /** Another message went over before this one's turn opened, so the turn must name its opener. */
  contested?: boolean
  contextMissing?: boolean
  turnItemId?: string
  replied?: boolean
  failure?: { itemId: string; result?: SwitchResult } // Kept by row, as an agent may correct it.
}

let attempt: SwitchAttempt | null = null
/** Seeded once from settings, then the only word on whether today's first attempt was taken. */
let claimedDay: number | undefined

// A fixed eighth of installs, so successes and failures come from the same ones.
const isOutcomeSampledInstall = (): boolean =>
  /^[01]/.test(telemetrySettings()?.installId ?? '') && isTelemetryEnabled()

const outcomeAgentKind = (agent: string) =>
  isTuiAgent(agent) ? tuiAgentToAgentKind(agent) : 'other'

const savedOutcomeDay = (key: 'switch' | 'lateModel'): number =>
  telemetrySettings()?.chatMessageSentDays?.[key] ?? -1

/** Records the first OpenCode late-model wait outcome each UTC day for a fixed eighth of installs. */
export function recordLateModelOutcome(
  agent: string,
  result: EventProps<'native_chat_late_model_outcome'>['result']
): void {
  try {
    if (!isOutcomeSampledInstall() || utcDayIndex(Date.now()) === savedOutcomeDay('lateModel')) {
      return
    }
    track('native_chat_late_model_outcome', {
      agent_kind: outcomeAgentKind(agent),
      result,
      sample_rate: 0.125
    })
  } catch {
    // Telemetry must never break or delay a chat send.
  }
}

function finish(ended: SwitchAttempt, result: SwitchResult): void {
  if (attempt !== ended) {
    return
  }
  attempt = null
  try {
    track('native_chat_switch_outcome', {
      agent_kind: outcomeAgentKind(ended.target),
      result,
      sample_rate: 0.125
    })
  } catch {
    // Telemetry must never break or delay a switch.
  }
}

/** Watches one send without touching its answer. Only a first run starts an attempt, never a replay. */
export function watchChatSwitchSend<T>(
  readRecord: () => AgentSessionRecord | null,
  caller: StructuredAgentSessionCaller,
  send: {
    envelope: { clientOperationId: string }
    body: { command?: unknown }
    userSend?: true
    targetSelection?: { agent: string }
  },
  run: (asked: (ledger: 'admit' | 'replay') => void) => Promise<AgentSessionMutationResult<T>>
): Promise<AgentSessionMutationResult<T>> {
  const local = caller.userClient === 'desktop' && !caller.telemetryOwnerKey
  const pick = local && send.userSend && !send.body.command ? send.targetSelection : undefined
  let eligible = false
  let ledgerAnswered = false
  let started: SwitchAttempt | null = null
  try {
    eligible = !!pick && isOutcomeSampledInstall()
  } catch {
    // Telemetry must never break or delay a switch.
  }
  const begin = (ledger?: 'admit' | 'replay') => {
    const skip = ledgerAnswered || ledger === 'replay'
    ledgerAnswered ||= !!ledger
    if (!pick || !eligible || skip) {
      return
    }
    try {
      const record = readRecord()
      const day = utcDayIndex(Date.now())
      claimedDay ??= savedOutcomeDay('switch')
      if (!record || record.provider === pick.agent || day === claimedDay) {
        return
      }
      claimedDay = day
      if (attempt) {
        finish(attempt, 'unconfirmed')
      }
      const messageId = send.envelope.clientOperationId
      attempt = started = { sessionId: record.sessionId, messageId, target: pick.agent }
    } catch {
      // Telemetry must never break or delay a switch.
    }
  }
  const failed = () => {
    // Refused before the ledger was asked, such as an agent that could not start to settle a rewind.
    begin()
    if (started && !started.recorded) {
      finish(started, 'not_admitted')
    }
  }
  const sent = run(begin)
  void sent.then((answer) => {
    const reason = answer.ok ? undefined : answer.refusal.details?.reason
    if (!answer.ok && reason !== 'outcomeUnknown' && reason !== 'operationIdReused') {
      failed()
    }
  }, failed)
  return sent
}

/** Each handover to an agent: the switch's own message arms its turn, no other can supply it. */
export function noteChatSwitchHandover(
  sessionId: string,
  { clientMessageId, queuedMessageId }: { clientMessageId: string; queuedMessageId?: string },
  contextMissing: boolean
): void {
  if (attempt?.sessionId !== sessionId) {
    return
  }
  const { messageId, target } = attempt
  if ((queuedMessageId ?? clientMessageId) !== messageId) {
    attempt.contested ||= !attempt.turnItemId
    return
  }
  const submissionId = clientMessageId
  attempt = { sessionId, messageId, target, recorded: true, submissionId, contextMissing }
}

export function observeChatSwitch(
  sessionId: string,
  journal: AgentSessionJournal,
  commit: JournalWriterCommit | undefined,
  provider: () => string | undefined
): void {
  const current = attempt
  if (current?.sessionId !== sessionId || !commit) {
    return
  }
  if (commit.publication?.resetPrompts || commit.forkInstalled) {
    attempt = null
    return
  }
  try {
    const { cards = [], promptDispatches, items = [], insertedItemIds } = commit.publication ?? {}
    const { messageId, submissionId, contested } = current
    const card = cards.find((entry) => entry.messageId === messageId)
    const ownItem = itemKey.agentJournalSubmissionKey(submissionId ?? messageId)
    current.recorded ||= !!card || items.some((item) => item.itemId === ownItem)
    const dispatch = promptDispatches?.find(
      (row) => (row.queuedMessageId ?? row.clientMessageId) === messageId
    )
    if (card?.state === 'withdrawn') {
      return finish(current, 'cancelled')
    }
    if (dispatch?.state === 'rejected') {
      // A card put back in the queue runs again.
      if (card?.state === 'waiting') {
        current.submissionId = undefined
        return
      }
      void journal.reads.submission(dispatch.clientMessageId).then(
        (sent) => finish(current, failureResult(sent?.rejection) ?? 'start_failed'),
        () => finish(current, 'unconfirmed')
      )
      return
    }
    if (!submissionId) {
      return
    }
    if (provider() !== current.target) {
      return dispatch?.state === 'accepted' ? finish(current, 'wrong_agent') : undefined
    }
    const rows = items.filter(isRootAgentJournalItem)
    current.turnItemId ??= rows.find(({ itemId, body }) => {
      const turn = turnRecord.readAgentJournalTurn(body)
      const opener = turn?.userItemId ?? ''
      const foreign = contested || itemKey.parseAgentJournalItemKey(opener)?.provider === 'orca'
      return turn && insertedItemIds?.includes(itemId) && (opener === ownItem || !foreign)
    })?.itemId
    if (!current.turnItemId) {
      return
    }
    let ended: AgentJournalTurnLifecycle | null = null
    for (const { itemId, body, turnScope } of rows) {
      if (itemId === current.turnItemId) {
        ended = turnRecord.readAgentJournalTurn(body)
      } else if (turnScope?.kind !== 'turn' || turnScope.turnItemId === current.turnItemId) {
        current.replied ||= body.kind === 'message' && body.role === 'assistant'
        const result = body.kind === 'status' ? failureResult(body.failure) : undefined
        if (result || current.failure?.itemId === itemId) {
          current.failure = { itemId, result }
        }
      }
    }
    if (ended && ended.state !== 'running') {
      finish(current, turnResult(current, ended))
    }
  } catch {
    // Telemetry must never break or delay a switch.
  }
}

const FAILURE_RESULTS: Partial<Record<string, SwitchResult>> = {
  cancelled: 'cancelled',
  chatClosed: 'cancelled',
  usageLimitReached: 'usage_limit',
  notSignedIn: 'no_account'
}

function failureResult(failure: unknown): SwitchResult | undefined {
  const fact = readAgentSessionFailureFact(failure)
  if (fact?.kind === 'agentSwitchFailed') {
    return fact.agentSwitch?.cause === 'noAccount' ? 'no_account' : 'switch_refused'
  }
  return FAILURE_RESULTS[fact?.kind ?? '']
}

function turnResult(current: SwitchAttempt, turn: AgentJournalTurnLifecycle): SwitchResult {
  const outcome = turnRecord.readAgentJournalTurnOutcome(turn)
  const verdict = agentTurnVerdict({ state: turn.state, outcome })
  if (verdict === 'success') {
    return current.contextMissing ? 'context_missing' : current.replied ? 'success' : 'no_reply'
  }
  if (verdict === 'failure' || verdict === 'interruption') {
    return current.failure?.result ?? 'turn_failed'
  }
  return verdict === 'cancellation' ? 'cancelled' : 'unconfirmed'
}
