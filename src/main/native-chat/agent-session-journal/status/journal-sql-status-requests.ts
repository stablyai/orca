import {
  hasStructuredAgentSessionRequest,
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionPrompt,
  structuredAgentSessionRequestFromItem,
  type StructuredAgentSessionLatestRequest
} from '#shared/agent-session/requests/structured-agent-session-latest-request'
import {
  commandTurnsByBody,
  isStructuredAgentSessionCommandRow
} from '#shared/agent-session/requests/structured-agent-session-command-entry'
import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField,
  normalizeStatusPromptField
} from '#shared/agent-status/contracts/agent-status-field-normalization'
import { stripQuietBotMarker } from '#shared/bot-quiet-result'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { codexBrowserCompletionTitle } from '#shared/agent-session/journal/codex-browser-completion'
import { antigravityUserDisplayText } from '#shared/agent-session/view/messages/antigravity-orca-context-prefix'
import {
  structuredAgentSessionBotRequest,
  type StructuredAgentSessionBotRequest
} from '#shared/agent-session/requests/structured-agent-session-bot-request'
import { readConnectorMessageAsker } from '#shared/connector-message-asker'
import { withTeamsNames } from '#shared/connectors/teams-tags'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import {
  compareJournalStatusPositions,
  type JournalStatusItem,
  type JournalStatusPosition
} from './journal-status-items'
import { resolveQuietSqlAssistant, type JournalQuietFallback } from './journal-sql-quiet-answer'

type JournalRequestStatus = {
  hasRequest: boolean
  latestPrompt: string
  latestRequest: StructuredAgentSessionLatestRequest | null
  latestTurn?: { itemId: string }
  lastAssistantMessage?: string
  /** The newest answer is a bot's quiet marker. */
  quietAnswer?: true
  /** The newest turn, running or settled, wrote no root assistant prose of its own. */
  withoutAssistantMessage?: true
  /** The row behind `lastAssistantMessage`; absent while the newest answer is a quiet marker. */
  lastAssistantItemId?: string
  /** A bot's session: who sent its newest request, skipping Orca's own messages. */
  botLatestRequest?: StructuredAgentSessionBotRequest | null
  quietFallback?: JournalQuietFallback
}

type Candidate = JournalStatusItem | Pick<JournalStatusItem, 'position'>

function* newestCandidates(...populations: Iterable<Candidate>[]): Iterable<JournalStatusItem> {
  const iterators = populations.map((items) => items[Symbol.iterator]())
  const next = iterators.map((iterator) => iterator.next())
  for (;;) {
    let winner = -1
    next.forEach((candidate, index) => {
      if (
        !candidate.done &&
        (winner === -1 ||
          compareJournalStatusPositions(candidate.value.position, next[winner]!.value!.position) >
            0)
      ) {
        winner = index
      }
    })
    if (winner === -1) {
      return
    }
    const row = next[winner]!.value!
    if ('item' in row) {
      yield row
    }
    next[winner] = iterators[winner]!.next()
  }
}

/** Named populations preserve whole-history existence/prompt and strict current-context verdicts. */
export function readJournalSqlRequestStatus(
  state: JournalSqlStatusContext,
  currentFence?: number | null,
  /** A bot's session, whose quiet-marker answers the preview skips. */
  botSession = false,
  /** Sends that never count as the latest request. */
  skipsSend?: (submission: AgentJournalSubmission) => boolean
): JournalRequestStatus {
  const order = state
  const selects = state.select
  const hasRequest =
    state.hasRequestItem() ||
    hasStructuredAgentSessionRequest([], order.statusInputs(), currentFence)
  if (!hasRequest) {
    return { hasRequest: false, latestPrompt: '', latestRequest: null }
  }
  const firstPrompt = selects({ kind: 'prompt' })[Symbol.iterator]().next().value
  let prompt = firstPrompt?.item
  if (prompt && antigravityUserDisplayText(prompt) === null) {
    prompt = undefined
    for (const row of selects({ kind: 'users', before: firstPrompt.position })) {
      if (antigravityUserDisplayText(row.item) !== null) {
        prompt = row.item
        break
      }
    }
  }
  const floor = selects({ kind: 'clear' })[Symbol.iterator]().next().value?.item.sequence ?? 0
  function* users(): Iterable<Candidate> {
    if (!firstPrompt || (floor && firstPrompt.position.sequence <= floor)) {
      return
    }
    yield firstPrompt
    yield* selects({ kind: 'users', before: firstPrompt.position, floor })
  }
  function* unknownUsersBetween(
    after: JournalStatusPosition | undefined,
    beforeInclusive: JournalStatusPosition | undefined
  ): Iterable<Candidate> {
    if (!firstPrompt || (floor && firstPrompt.position.sequence <= floor)) {
      return
    }
    if (after && compareJournalStatusPositions(firstPrompt.position, after) <= 0) {
      return
    }
    if (after && beforeInclusive && compareJournalStatusPositions(beforeInclusive, after) <= 0) {
      return
    }
    const cap =
      beforeInclusive && compareJournalStatusPositions(beforeInclusive, firstPrompt.position) < 0
        ? beforeInclusive
        : firstPrompt.position
    // Wait until the merge reaches this window before scanning prompts.
    yield { position: cap }
    yield* selects({
      kind: 'users',
      unknown: true,
      ...(after ? { after } : {}),
      ...(beforeInclusive ? { before: { ...cap, ordinal: cap.ordinal + 1 } } : {}),
      direction: 'desc',
      floor
    })
  }
  function* turnsAndUnknownUsers(): Iterable<Candidate> {
    let previousTurn: JournalStatusPosition | undefined
    for (const turn of selects({ kind: 'turns', root: true, floor })) {
      yield* unknownUsersBetween(turn.position, previousTurn)
      yield turn
      previousTurn = turn.position
    }
    yield* unknownUsersBetween(undefined, previousTurn)
  }
  const bodyOf = (id: string) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  }
  const commands = commandTurnsByBody(bodyOf)
  let latestRequest: StructuredAgentSessionLatestRequest | null = null
  let latestTurnOrdinal: { itemId: string; ordinal: number } | undefined
  for (const { item, position } of newestCandidates(
    turnsAndUnknownUsers(),
    state.failedItems(floor)
  )) {
    const displayed = state.displayed(item.itemId)
    if (!displayed) {
      continue
    }
    // A turn supplies its own verdict, regardless of any rejected submission.
    const submission = displayed.body.kind === 'turn' ? undefined : order.inputForItem(item.itemId)
    if (submission && skipsSend?.(submission)) {
      continue
    }
    const current =
      submission && (!floor || (submission.acceptedSequence ?? 0) > floor) ? submission : undefined
    const candidate = structuredAgentSessionRequestFromItem(
      displayed,
      current,
      (id) => {
        const send = order.steerInput(id)
        return (
          send?.answeredInTurn?.via === 'steer' &&
          send.answeredInTurn.turnItemId === id &&
          (!floor || (send.acceptedSequence ?? 0) > floor)
        )
      },
      commands
    )
    if (candidate !== undefined) {
      if (candidate?.kind === 'turn') {
        latestTurnOrdinal = { itemId: item.itemId, ordinal: position.ordinal }
      }
      latestRequest = candidate
      break
    }
  }
  let assistant = ''
  let assistantRow: JournalStatusItem | undefined
  let blockingUser: JournalStatusItem | undefined
  for (const row of newestCandidates(selects({ kind: 'assistant-prose', floor }), users())) {
    const { item } = row
    if (
      isStructuredAgentSessionCommandRow(item, commands) ||
      codexBrowserCompletionTitle(item) !== null
    ) {
      continue
    }
    if (item.body.kind === 'message' && item.body.role === 'user') {
      blockingUser = row
      break
    }
    const prose = latestStructuredAgentSessionAssistantMessage([item], bodyOf)
    if (!prose.trim()) {
      continue
    }
    assistant = prose
    assistantRow = row
    break
  }
  const resolved = botSession
    ? resolveQuietSqlAssistant({
        selects,
        floor,
        commands,
        bodyOf,
        assistant,
        assistantRow,
        blockingUser,
        latestRequest,
        latestTurnOrdinal
      })
    : { assistant, quietAnswer: false }
  const assistantScope = assistantRow?.item.turnScope
  const withoutAssistantMessage =
    latestTurnOrdinal !== undefined &&
    (assistantScope?.kind === 'turn'
      ? assistantScope.turnItemId !== latestTurnOrdinal.itemId
      : !assistantRow || assistantRow.position.ordinal < latestTurnOrdinal.ordinal)
  // Bot requests skip agent mail; use the person-prompt partial index instead of walking mail.
  function* newestBotUsers(newest: typeof firstPrompt) {
    if (!newest) {
      return
    }
    if (newest.item.body.kind === 'message' && newest.item.body.from === undefined) {
      yield newest.item
    }
    for (const row of selects({ kind: 'users', fromPerson: true, before: newest.position })) {
      yield row.item
    }
  }
  function* askers() {
    for (const row of users()) {
      if ('item' in row && row.item.body.kind === 'message') {
        yield readConnectorMessageAsker(row.item.body.asker)
      }
    }
  }
  const lastAssistantMessage = normalizeOptionalField(
    withTeamsNames(
      botSession ? stripQuietBotMarker(resolved.assistant) : resolved.assistant,
      askers
    ),
    AGENT_STATUS_MAX_FIELD_LENGTH
  )
  return {
    hasRequest: true,
    latestPrompt: normalizeStatusPromptField(
      prompt ? latestStructuredAgentSessionPrompt([prompt]) : ''
    ),
    ...(botSession
      ? { botLatestRequest: structuredAgentSessionBotRequest(newestBotUsers(firstPrompt)) }
      : {}),
    latestRequest,
    ...(latestTurnOrdinal ? { latestTurn: { itemId: latestTurnOrdinal.itemId } } : {}),
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
    ...(resolved.quietAnswer ? { quietAnswer: true as const } : {}),
    ...(resolved.quietFallback ? { quietFallback: resolved.quietFallback } : {}),
    ...(withoutAssistantMessage ? { withoutAssistantMessage: true as const } : {}),
    ...(assistantRow && !resolved.quietAnswer
      ? { lastAssistantItemId: assistantRow.item.itemId }
      : {})
  }
}

/** Why the settled latest request failed: a refused send's rejection, else the failed turn's
 *  last root status error (ignoring retries; an untyped error clears an earlier typed reason). */
export function readJournalSqlTurnFailure(
  state: JournalSqlStatusContext,
  floor: number,
  latestRequest: StructuredAgentSessionLatestRequest | null,
  latestTurn?: { itemId: string }
): AgentSessionFailureFact | undefined {
  if (latestRequest?.kind === 'refused-send') {
    const submission = state
      .statusInputs()
      .find(
        (entry) =>
          entry.dispatchState === 'rejected' &&
          agentJournalSubmissionKey(entry.clientMessageId) === latestRequest.id
      )
    return readAgentSessionFailureFact(submission?.rejection)
  }
  let failure: AgentSessionFailureFact | undefined
  const statuses = latestTurn
    ? state.select({ kind: 'scoped-statuses', turnItemId: latestTurn.itemId, floor })
    : []
  for (const { item } of statuses) {
    const body = isRootAgentJournalItem(item) ? state.displayed(item.itemId)?.body : undefined
    if (
      body?.kind === 'status' &&
      (body.failure ? body.failure.kind !== 'providerRetrying' : body.tone === 'error')
    ) {
      failure = readAgentSessionFailureFact(body.failure)
    }
  }
  return failure
}
