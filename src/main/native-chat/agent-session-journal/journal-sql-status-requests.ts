import {
  hasStructuredAgentSessionRequest,
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionPrompt,
  structuredAgentSessionRequestFromItem,
  type StructuredAgentSessionLatestRequest
} from '../../../shared/agent-session/requests/structured-agent-session-latest-request'
import { isConversationMessage } from '../../../shared/agent-session/journal/agent-session-conversation-message'
import {
  commandTurnsByBody,
  isStructuredAgentSessionCommandRow
} from '../../../shared/agent-session/requests/structured-agent-session-command-entry'
import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField,
  normalizePromptField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import { isQuietBotResult, stripQuietBotMarker } from '../../../shared/bot-quiet-result'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexBrowserCompletionTitle } from '../../../shared/agent-session/journal/codex-browser-completion'
import { antigravityUserDisplayText } from '../../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import {
  compareJournalStatusPositions,
  type JournalStatusItem,
  type JournalStatusPosition
} from './journal-status-items'
import {
  extendTaskTeardown,
  type TaskTeardownSuffix
} from '../../../shared/agent-session/requests/turn-reply-task-teardown'

export type JournalRequestStatus = {
  hasRequest: boolean
  latestMessageAt?: number
  latestPrompt: string
  latestRequest: StructuredAgentSessionLatestRequest | null
  lastAssistantMessage?: string
  /** The newest answer is a bot's quiet marker. */
  quietAnswer?: true
}

function* newestCandidates(
  ...populations: Iterable<JournalStatusItem>[]
): Iterable<JournalStatusItem> {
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
    yield next[winner]!.value!
    next[winner] = iterators[winner]!.next()
  }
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
  const bodyOf = (id: string) => {
    const item = state.displayed(id)
    return item && (!floor || item.sequence > floor) ? item.body : null
  }
  const commands = commandTurnsByBody(bodyOf)
  let latestRequest: StructuredAgentSessionLatestRequest | null = null
  let latestTurnOrdinal: { itemId: string; ordinal: number } | undefined
  for (const { item, position } of newestCandidates(
    selects({ kind: 'turns', root: true, floor }),
    selects({ kind: 'users', unknown: true, floor }),
    state.failedItems(floor)
  )) {
    if (!latestTurnOrdinal && item.body.kind === 'turn') {
      latestTurnOrdinal = { itemId: item.itemId, ordinal: position.ordinal }
    }
    const submission = order.inputForItem(item.itemId)
    const current =
      submission && (!floor || (submission.acceptedSequence ?? 0) > floor) ? submission : undefined
    const displayed = state.displayed(item.itemId)
    if (!displayed) {
      continue
    }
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
      latestRequest = candidate
      break
    }
  }
  let assistant = ''
  let assistantRow: JournalStatusItem | undefined
  for (const row of newestCandidates(
    selects({ kind: 'assistant-prose', floor }),
    selects({ kind: 'users', floor })
  )) {
    const { item } = row
    if (
      isStructuredAgentSessionCommandRow(item, commands) ||
      codexBrowserCompletionTitle(item) !== null
    ) {
      continue
    }
    if (item.body.kind === 'message' && item.body.role === 'user') {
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
  let quietAnswer = botSession && isQuietBotResult(assistant)
  if (quietAnswer) {
    // After a bot's quiet answer, its preview is its newest answer that said something.
    assistant = ''
    let fallbackAssistant = ''
    let nextTurn: JournalStatusItem | undefined
    let nextTurnLoaded = false
    let boundaries: Iterator<JournalStatusItem> | undefined
    let boundary: JournalStatusPosition | undefined
    let nextBoundary: JournalStatusPosition | undefined
    for (const { item, position } of selects({ kind: 'assistant-prose', floor })) {
      const prose = isStructuredAgentSessionCommandRow(item, commands)
        ? ''
        : latestStructuredAgentSessionAssistantMessage([item], bodyOf)
      if (!prose.trim() || isQuietBotResult(prose)) {
        continue
      }
      fallbackAssistant ||= prose
      const scope = assistantRow?.item.turnScope
      if (
        !assistantRow ||
        scope?.kind !== 'turn' ||
        item.turnScope?.kind !== 'turn' ||
        item.turnScope.turnItemId !== scope.turnItemId
      ) {
        assistant = fallbackAssistant
        break
      }
      // Execution turns run serially, even when local commands interleave with an active turn.
      if (!nextTurnLoaded) {
        nextTurn = selects({
          kind: 'next-execution-turn',
          after: assistantRow.position
        })
          [Symbol.iterator]()
          .next().value
        nextTurnLoaded = true
      }
      if (boundaries === undefined) {
        const blocked = markerFollowsWork(
          selects({
            kind: 'tools',
            after: position,
            before: nextTurn?.position,
            turnItemId: scope.turnItemId
          })
        )
        if (!blocked) {
          assistant = prose
          quietAnswer = false
          break
        }
        boundaries = selects({
          kind: 'reply-boundaries',
          turnItemId: scope.turnItemId,
          before: assistantRow.position,
          ...(latestTurnOrdinal?.itemId === scope.turnItemId
            ? { afterOrdinal: latestTurnOrdinal.ordinal }
            : {}),
          floor
        })[Symbol.iterator]()
        boundary = boundaries.next().value?.position
        if (!boundary) {
          assistant = fallbackAssistant
          break
        }
      }
      // Both iterators descend in order: advance past boundaries after this prose to find the nearest one.
      while (boundary && compareJournalStatusPositions(boundary, position) > 0) {
        nextBoundary = boundary
        boundary = boundaries.next().value?.position
      }
      if (
        nextBoundary &&
        compareJournalStatusPositions(nextBoundary, position) > 0 &&
        !markerFollowsWork(
          selects({
            kind: 'tools',
            after: position,
            before: nextBoundary,
            turnItemId: scope.turnItemId
          })
        )
      ) {
        assistant = prose
        quietAnswer = false
        break
      }
      if (!boundary) {
        assistant = fallbackAssistant
        break
      }
    }
    assistant ||= fallbackAssistant
  }
  const latestMessageAt = latestJournalMessageAt(state)
  const lastAssistantMessage = normalizeOptionalField(
    botSession ? stripQuietBotMarker(assistant) : assistant,
    AGENT_STATUS_MAX_FIELD_LENGTH
  )
  return {
    hasRequest: true,
    ...(latestMessageAt !== undefined ? { latestMessageAt } : {}),
    latestPrompt: normalizePromptField(prompt ? latestStructuredAgentSessionPrompt([prompt]) : ''),
    latestRequest,
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
    ...(quietAnswer ? { quietAnswer: true as const } : {})
  }
}

function latestJournalMessageAt(state: JournalSqlStatusContext): number | undefined {
  const commands = commandTurnsByBody((id) => state.displayed(id)?.body)
  for (const { item } of state.select({ kind: 'conversation-messages' })) {
    if (isConversationMessage(item, commands)) {
      return item.observedAt
    }
  }
  return undefined
}

/** Completed task teardown can follow an answer without turning it into commentary. */
function markerFollowsWork(tools: Iterable<JournalStatusItem>): boolean {
  let suffix: TaskTeardownSuffix | undefined
  for (const { item } of tools) {
    suffix = item.body.kind === 'tool-call' ? extendTaskTeardown(suffix, item.body) : undefined
    if (!suffix) {
      return true
    }
  }
  return suffix?.kind === 'lookup'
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
