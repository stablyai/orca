import {
  hasStructuredAgentSessionRequest,
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionPrompt,
  structuredAgentSessionRequestFromItem,
  type StructuredAgentSessionLatestRequest
} from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import {
  commandTurnsByBody,
  isStructuredAgentSessionCommandRow
} from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField,
  normalizePromptField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import { stripQuietBotMarker } from '../../../shared/bot-quiet-result'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexBrowserCompletionTitle } from '../../../shared/agent-session/journal/codex-browser-completion'
import { antigravityUserDisplayText } from '../../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { compareJournalStatusPositions, type JournalStatusItem } from './journal-status-items'
import {
  isQuietAssistantRow,
  rootAssistantProse
} from '../../../shared/agent-session/requests/structured-agent-session-assistant-prose'
import { markerFollowsWork, resolveQuietSqlAssistant } from './journal-sql-quiet-answer'

export type JournalRequestStatus = {
  hasRequest: boolean
  latestPrompt: string
  latestRequest: StructuredAgentSessionLatestRequest | null
  lastAssistantMessage?: string
  /** The newest answer is a bot's quiet marker. */
  quietAnswer?: true
  botReplyCount?: number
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

/** The journal projects one final row per message, regardless of stream revisions. */
function countBotReplies(
  select: JournalSqlStatusContext['select'],
  turnItemId: string,
  floor: number,
  commands: Pick<ReadonlySet<string>, 'has'>
): number {
  let count = 0
  const boundaries = select({ kind: 'reply-boundaries', turnItemId, floor })[Symbol.iterator]()
  let boundary: JournalStatusItem | undefined
  let before: JournalStatusItem | undefined
  for (const { item, position } of select({ kind: 'assistant-prose', turnItemId, floor })) {
    if (isStructuredAgentSessionCommandRow(item, commands)) {
      continue
    }
    const prose = rootAssistantProse(item)
    if (!prose.trim() || isQuietAssistantRow(item, prose)) {
      continue
    }
    // Both scans descend. Work in a later wake must not hide a finished answer.
    if (
      markerFollowsWork(
        select({ kind: 'tools', after: position, turnItemId, before: before?.position })
      )
    ) {
      boundary ??= boundaries.next().value
      if (!boundary || compareJournalStatusPositions(boundary.position, position) <= 0) {
        if (!boundary) {
          break
        }
        continue
      }
      do {
        before = boundary
        boundary = boundaries.next().value
      } while (boundary && compareJournalStatusPositions(boundary.position, position) > 0)
      if (
        markerFollowsWork(
          select({ kind: 'tools', after: position, turnItemId, before: before.position })
        )
      ) {
        continue
      }
    }
    count++
  }
  return count
}

/** Named populations preserve whole-history existence/prompt and strict current-context verdicts. */
export function readJournalSqlRequestStatus(
  state: JournalSqlStatusContext,
  currentFence?: number | null,
  /** A bot's session, whose quiet-marker answers the preview skips. */
  botSession = false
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
  function* users(unknown?: true): Iterable<Candidate> {
    if (!firstPrompt || (floor && firstPrompt.position.sequence <= floor)) {
      return
    }
    if (unknown) {
      // No unknown prompt can be newer. Run that filter only when the merge reaches this position.
      yield { position: firstPrompt.position }
      yield* selects({ kind: 'users', unknown: true, floor })
    } else {
      yield firstPrompt
      yield* selects({ kind: 'users', before: firstPrompt.position, floor })
    }
  }
  const bodyOf = (id: string) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  }
  const commands = commandTurnsByBody(bodyOf)
  let latestRequest: StructuredAgentSessionLatestRequest | null = null
  let latestTurnOrdinal: { itemId: string; ordinal: number } | undefined
  for (const { item, position } of newestCandidates(
    selects({ kind: 'turns', root: true, floor }),
    users(true),
    state.failedItems(floor)
  )) {
    const displayed = state.displayed(item.itemId)
    if (!displayed) {
      continue
    }
    // A turn supplies its own verdict, regardless of any rejected submission.
    const submission = displayed.body.kind === 'turn' ? undefined : order.inputForItem(item.itemId)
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
  const lastAssistantMessage = normalizeOptionalField(
    botSession ? stripQuietBotMarker(resolved.assistant) : resolved.assistant,
    AGENT_STATUS_MAX_FIELD_LENGTH
  )
  return {
    hasRequest: true,
    latestPrompt: normalizePromptField(prompt ? latestStructuredAgentSessionPrompt([prompt]) : ''),
    latestRequest,
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
    ...(botSession &&
    latestTurnOrdinal &&
    latestRequest?.outcome === 'success' &&
    !resolved.quietAnswer
      ? { botReplyCount: countBotReplies(selects, latestTurnOrdinal.itemId, floor, commands) }
      : {}),
    ...(resolved.quietAnswer ? { quietAnswer: true as const } : {})
  }
}

/** Why the settled latest request failed: a refused send's rejection, else the newest failure status
 *  since the last person message; a retry in progress is not why the turn ended. */
export function readJournalSqlTurnFailure(
  state: JournalSqlStatusContext,
  floor: number,
  latestRequest: StructuredAgentSessionLatestRequest | null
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
  for (const { item } of newestCandidates(
    state.select({ kind: 'users', floor }),
    state.failedItems(floor)
  )) {
    const body = state.displayed(item.itemId)?.body
    if (body?.kind === 'message' && body.role === 'user') {
      return undefined
    }
    if (body?.kind === 'status' && body.failure && body.failure.kind !== 'providerRetrying') {
      return readAgentSessionFailureFact(body.failure)
    }
  }
  return undefined
}
