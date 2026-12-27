import {
  hasStructuredAgentSessionRequest,
  latestStructuredAgentSessionAssistantMessage,
  latestStructuredAgentSessionPrompt,
  structuredAgentSessionRequestFromItem,
  type StructuredAgentSessionLatestRequest
} from '../../../../shared/agent-session/requests/structured-agent-session-latest-request'
import {
  commandTurnsByBody,
  isStructuredAgentSessionCommandRow
} from '../../../../shared/agent-session/requests/structured-agent-session-command-entry'
import {
  AGENT_STATUS_MAX_FIELD_LENGTH,
  normalizeOptionalField,
  normalizeStatusPromptField
} from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { stripQuietBotMarker } from '../../../../shared/bot-quiet-result'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexBrowserCompletionTitle } from '../../../../shared/agent-session/journal/codex-browser-completion'
import { antigravityUserDisplayText } from '../../../../shared/agent-session/view/messages/antigravity-orca-context-prefix'
import {
  structuredAgentSessionBotRequest,
  type StructuredAgentSessionBotRequest
} from '../../../../shared/agent-session/requests/structured-agent-session-bot-request'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import {
  compareJournalStatusPositions,
  type JournalStatusItem,
  type JournalStatusPosition
} from './journal-status-items'
import { resolveQuietSqlAssistant } from './journal-sql-quiet-answer'
import { isJournalSqlNoWorkWakeTurn } from './journal-sql-wake-turn'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'

export type JournalRequestStatus = {
  hasRequest: boolean
  latestPrompt: string
  latestRequest: StructuredAgentSessionLatestRequest | null
  lastAssistantMessage?: string
  /** The newest answer is a bot's quiet marker. */
  quietAnswer?: true
  /** The settled turn wrote no root assistant prose of its own. */
  withoutAssistantMessage?: true
  /** The settled self-started wake turn held no agent work beyond its task notices. */
  noWorkWakeTurn?: true
  /** A bot's session: who sent its newest request, skipping Orca's own messages. */
  botLatestRequest?: StructuredAgentSessionBotRequest | null
}

function assistantRowBelongsToTurn(
  row: JournalStatusItem | undefined,
  turn: { itemId: string; position: JournalStatusPosition } | undefined
): boolean {
  if (!row || !turn) {
    return false
  }
  if (row.item.turnScope?.kind === 'turn') {
    return row.item.turnScope.turnItemId === turn.itemId
  }
  return compareJournalStatusPositions(row.position, turn.position) > 0
}

function readSettledTurnNotificationFlags(
  scope: JournalSqlStatusContext['scope'],
  latestRequest: StructuredAgentSessionLatestRequest | null,
  latestTurn:
    | { itemId: string; item: AgentJournalRenderItem; position: JournalStatusPosition }
    | undefined,
  assistantRow: JournalStatusItem | undefined
): Pick<JournalRequestStatus, 'withoutAssistantMessage' | 'noWorkWakeTurn'> {
  if (latestRequest?.kind !== 'turn' || latestRequest.turnState === 'running' || !latestTurn) {
    return {}
  }
  const withoutAssistantMessage = !assistantRowBelongsToTurn(assistantRow, latestTurn)
  const noWorkWakeTurn =
    latestRequest.selfStarted === true && isJournalSqlNoWorkWakeTurn(scope, latestTurn.item)
  return {
    ...(withoutAssistantMessage ? { withoutAssistantMessage: true as const } : {}),
    ...(noWorkWakeTurn ? { noWorkWakeTurn: true as const } : {})
  }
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
  let latestTurn:
    | { itemId: string; item: AgentJournalRenderItem; position: JournalStatusPosition }
    | undefined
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
        latestTurn = { itemId: item.itemId, item: displayed, position }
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
  const latestTurnOrdinal = latestTurn
    ? { itemId: latestTurn.itemId, ordinal: latestTurn.position.ordinal }
    : undefined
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
  const turnFlags = readSettledTurnNotificationFlags(
    state.scope,
    latestRequest,
    latestTurn,
    assistantRow
  )
  // The prompt row, then every user row before it: the same rows newest first as the array read.
  function* newestUsers(newest: typeof firstPrompt) {
    if (newest) {
      yield newest.item
      for (const row of selects({ kind: 'users', before: newest.position })) {
        yield row.item
      }
    }
  }
  const lastAssistantMessage = normalizeOptionalField(
    botSession ? stripQuietBotMarker(resolved.assistant) : resolved.assistant,
    AGENT_STATUS_MAX_FIELD_LENGTH
  )
  return {
    hasRequest: true,
    latestPrompt: normalizeStatusPromptField(
      prompt ? latestStructuredAgentSessionPrompt([prompt]) : ''
    ),
    ...(botSession
      ? { botLatestRequest: structuredAgentSessionBotRequest(newestUsers(firstPrompt)) }
      : {}),
    latestRequest,
    ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
    ...(resolved.quietAnswer ? { quietAnswer: true as const } : {}),
    ...turnFlags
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
