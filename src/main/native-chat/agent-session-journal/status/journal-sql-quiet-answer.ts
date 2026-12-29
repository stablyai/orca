import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  latestStructuredAgentSessionAssistantMessage,
  turnEndedAt,
  type StructuredAgentSessionLatestRequest
} from '#shared/agent-session/requests/structured-agent-session-latest-request'
import {
  commandTurnsByBody,
  isStructuredAgentSessionCommandRow
} from '#shared/agent-session/requests/structured-agent-session-command-entry'
import { agentSessionCurrentContextBody } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { codexBrowserCompletionTitle } from '#shared/agent-session/journal/codex-browser-completion'
import {
  hasOnlyPlainTextBlocks,
  isQuietAssistantRow
} from '#shared/agent-session/requests/structured-agent-session-assistant-prose'
import { questionAskedWithoutWaiting } from '#shared/agent-session/requests/structured-agent-session-turn-reply'
import { withoutCodexAutomationCardBlocks } from '#shared/agent-session/view/messages/codex-automation-cards'
import {
  extendTaskTeardown,
  type TaskTeardownSuffix
} from '#shared/agent-session/requests/turn-reply-task-teardown'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import { isJournalSqlNoWorkWakeTurn } from './journal-sql-wake-turn'
import {
  compareJournalStatusPositions,
  type JournalStatusItem,
  type JournalStatusPosition
} from './journal-status-items'

/** What unread is judged by: the newest words ahead of a quiet answer, and the quiet turns after them. */
export type JournalQuietFallback = {
  reply: JournalStatusItem
  quietTurnItemIds: ReadonlySet<string>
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

type QuietSqlInput = {
  selects: JournalSqlStatusContext['select']
  floor: number
  commands: Pick<ReadonlySet<string>, 'has'>
  bodyOf: (id: string) => AgentJournalItemBody | null
  assistant: string
  assistantRow: JournalStatusItem | undefined
  blockingUser: JournalStatusItem | undefined
  latestRequest: StructuredAgentSessionLatestRequest | null
  latestTurnOrdinal: { itemId: string; ordinal: number } | undefined
}

/** What one turn ending in a quiet marker holds. */
type QuietTurn = {
  /** Its answer ahead of the marker; finding one means the turn was not quiet. */
  answer?: string
  newest?: string
  /** Its newest question asked without waiting. */
  asked?: string
  /** The first row read past the turn. */
  next?: JournalStatusItem
}

const END_OF_JOURNAL: JournalStatusPosition = {
  sequence: Number.MAX_SAFE_INTEGER,
  sequenceIndex: Number.MAX_SAFE_INTEGER,
  ordinal: Number.MAX_SAFE_INTEGER
}

function quietProse(input: QuietSqlInput, item: JournalStatusItem['item']): string {
  return isStructuredAgentSessionCommandRow(item, input.commands)
    ? ''
    : latestStructuredAgentSessionAssistantMessage([item], input.bodyOf)
}

/** `rows`: assistant prose newest first, read up to the marker or through it. */
function readQuietTurn(
  input: QuietSqlInput,
  marker: JournalStatusItem,
  rows: Iterator<JournalStatusItem>
): QuietTurn {
  const { selects, floor, latestTurnOrdinal } = input
  const scope = marker.item.turnScope
  let newest: string | undefined
  let asked: string | undefined
  /** False once no earlier prose can be the answer. */
  let open = true
  let nextTurn: JournalStatusItem | undefined
  let nextTurnLoaded = false
  let boundaries: Iterator<JournalStatusItem> | undefined
  let boundary: JournalStatusPosition | undefined
  let nextBoundary: JournalStatusPosition | undefined
  for (let row = rows.next(); !row.done; row = rows.next()) {
    const { item, position } = row.value
    const prose = quietProse(input, item)
    if (!prose.trim()) {
      continue
    }
    const sameTurn =
      scope?.kind === 'turn' &&
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === scope.turnItemId
    const quiet = isQuietAssistantRow(item, prose)
    if (!sameTurn && (!quiet || item.turnScope?.kind === 'turn')) {
      return { newest, asked, next: row.value }
    }
    if (quiet) {
      continue
    }
    newest ??= prose
    if (questionAskedWithoutWaiting(item.body) !== undefined) {
      asked ??= prose
    }
    if (!open || scope?.kind !== 'turn') {
      continue
    }
    // Execution turns run serially, even when local commands interleave with an active turn.
    if (!nextTurnLoaded) {
      nextTurn = selects({ kind: 'next-execution-turn', after: marker.position })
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
        return { answer: prose }
      }
      boundaries = selects({
        kind: 'reply-boundaries',
        turnItemId: scope.turnItemId,
        before: marker.position,
        ...(latestTurnOrdinal?.itemId === scope.turnItemId
          ? { afterOrdinal: latestTurnOrdinal.ordinal }
          : {}),
        floor
      })[Symbol.iterator]()
      boundary = boundaries.next().value?.position
      if (!boundary) {
        open = false
        continue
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
      return { answer: prose }
    }
    open = Boolean(boundary)
  }
  return { newest, asked }
}

/** The preview of a turn with no answer; undefined to look at earlier turns. */
function unansweredPreview(
  input: QuietSqlInput,
  marker: JournalStatusItem,
  { newest, asked }: QuietTurn
): string | undefined {
  const { selects, floor, bodyOf } = input
  const scope = marker.item.turnScope
  if (newest === undefined || scope?.kind !== 'turn') {
    return undefined
  }
  const turn = readAgentJournalTurn(bodyOf(scope.turnItemId) ?? undefined)
  if (turn?.outcome !== 'success') {
    return newest
  }
  const [nextTurn] = selects({ kind: 'next-execution-turn', after: marker.position })
  const [lastBoundary] = selects({
    kind: 'reply-boundaries',
    turnItemId: scope.turnItemId,
    before: nextTurn?.position ?? END_OF_JOURNAL,
    floor
  })
  // A wakeup past the marker leaves the reply's step behind it, so its words stay shown.
  const woken =
    lastBoundary && compareJournalStatusPositions(lastBoundary.position, marker.position) > 0
  return woken ? newest : asked
}

/** Passes `rows` on, noting the quiet turns ahead of their first other words, and that row. */
function* noteQuietFallback(
  input: QuietSqlInput,
  rows: Iterable<JournalStatusItem>,
  found: { reply?: JournalStatusItem; quietTurnItemIds: Set<string> }
): Generator<JournalStatusItem> {
  for (const row of rows) {
    const prose = found.reply ? '' : quietProse(input, row.item)
    if (prose.trim()) {
      if (!isQuietAssistantRow(row.item, prose)) {
        found.reply = row
      } else if (row.item.turnScope?.kind === 'turn') {
        found.quietTurnItemIds.add(row.item.turnScope.turnItemId)
      }
    }
    yield row
  }
}

export function resolveQuietSqlAssistant(input: QuietSqlInput): {
  assistant: string
  quietAnswer: boolean
  quietFallback?: JournalQuietFallback
} {
  const { selects, floor, commands, bodyOf, latestRequest, latestTurnOrdinal } = input
  let { assistant, assistantRow } = input
  const keepAssistant = Boolean(assistantRow)
  // A newer outside user/mail row clears lastAssistantMessage, but must not hide a settled quiet turn.
  if (
    !assistantRow &&
    latestRequest?.kind === 'turn' &&
    latestRequest.turnState !== 'running' &&
    latestRequest.outcome === 'success' &&
    latestTurnOrdinal &&
    (input.blockingUser?.item.turnScope?.kind !== 'turn' ||
      input.blockingUser.item.turnScope.turnItemId !== latestTurnOrdinal.itemId)
  ) {
    for (const row of selects({
      kind: 'assistant-prose',
      turnItemId: latestTurnOrdinal.itemId,
      floor
    })) {
      if (
        isStructuredAgentSessionCommandRow(row.item, commands) ||
        codexBrowserCompletionTitle(row.item) !== null
      ) {
        continue
      }
      const prose = latestStructuredAgentSessionAssistantMessage([row.item], bodyOf)
      if (!prose.trim()) {
        continue
      }
      if (isQuietAssistantRow(row.item, prose)) {
        let steeredAfter = false
        for (const user of selects({
          kind: 'users',
          after: row.position,
          before: input.blockingUser?.position,
          floor
        })) {
          if (
            user.item.turnScope?.kind === 'turn' &&
            user.item.turnScope.turnItemId === latestTurnOrdinal.itemId
          ) {
            steeredAfter = true
            break
          }
        }
        if (!steeredAfter) {
          assistant = prose
          assistantRow = row
        }
      }
      break
    }
  }
  let quietAnswer = isQuietAssistantRow(assistantRow?.item, assistant)
  if (!quietAnswer) {
    return { assistant, quietAnswer: false }
  }
  // After a bot's quiet answer, its preview is its newest answer that said something.
  assistant = ''
  const found: { reply?: JournalStatusItem; quietTurnItemIds: Set<string> } = {
    quietTurnItemIds: new Set()
  }
  const rows = noteQuietFallback(
    input,
    selects({
      kind: 'assistant-prose',
      ...(keepAssistant ? {} : { turnItemId: latestTurnOrdinal?.itemId }),
      floor
    }),
    found
  )
  let marker = assistantRow
  while (marker) {
    const turn = readQuietTurn(input, marker, rows)
    // Only the newest marker's turn says whether this reply was quiet.
    if (marker === assistantRow) {
      quietAnswer = turn.answer === undefined
    }
    const shown = turn.answer ?? unansweredPreview(input, marker, turn)
    if (shown !== undefined || !turn.next) {
      assistant = shown ?? ''
      break
    }
    const prose = quietProse(input, turn.next.item)
    if (!isQuietAssistantRow(turn.next.item, prose)) {
      assistant = prose
      break
    }
    marker = turn.next
  }
  const { reply, quietTurnItemIds } = found
  return {
    assistant: keepAssistant ? assistant : '',
    quietAnswer,
    ...(keepAssistant && quietAnswer && reply ? { quietFallback: { reply, quietTurnItemIds } } : {})
  }
}

/** A visual, card or other non-text block, which the prose reads leave out. */
function showsMoreThanProse(item: JournalStatusItem['item']): boolean {
  return (
    item.body.kind !== 'message' ||
    !hasOnlyPlainTextBlocks(item.body.blocks) ||
    withoutCodexAutomationCardBlocks(item) !== item
  )
}

/** When the shown reply's turn ended, if before `statusStartedAt`; undefined unless only successful quiet turns that showed nothing followed it. */
export function readJournalSqlQuietReplyEndedAt(
  state: JournalSqlStatusContext,
  floor: number,
  fallback: JournalQuietFallback | undefined,
  statusStartedAt = 0
): number | undefined {
  const turnScope = fallback?.reply.item.turnScope
  if (!fallback || turnScope?.kind !== 'turn') {
    return undefined
  }
  const { reply, quietTurnItemIds } = fallback
  const after = reply.position
  const unknownUsers = state.select({ kind: 'users', unknown: true, after, floor })
  const refusedSend = state.failedItems(floor)[Symbol.iterator]().next().value
  if (
    unknownUsers[Symbol.iterator]().next().value ||
    (refusedSend && compareJournalStatusPositions(refusedSend.position, after) > 0)
  ) {
    return undefined
  }
  const commands = commandTurnsByBody(agentSessionCurrentContextBody(state.displayed, floor))
  for (const { item, position } of state.select({ kind: 'turns', root: true, floor })) {
    const displayed = state.displayed(item.itemId)
    const turn = readAgentJournalTurn(displayed?.body)
    if (item.itemId === turnScope.turnItemId) {
      const endedAt =
        displayed && turn && turn.state !== 'running' ? turnEndedAt(displayed, turn) : undefined
      if (endedAt === undefined || endedAt >= statusStartedAt) {
        return undefined
      }
      for (const { item: later, position: laterPosition } of state.select({
        kind: 'assistant-after-turn',
        turnItemId: item.itemId,
        afterOrdinal: position.ordinal,
        floor
      })) {
        // Cards have no turn, so one from the shown reply's own turn is told by its place.
        if (
          later.body.kind !== 'message' &&
          compareJournalStatusPositions(laterPosition, after) < 0
        ) {
          continue
        }
        if (!isStructuredAgentSessionCommandRow(later, commands) && showsMoreThanProse(later)) {
          return undefined
        }
      }
      return endedAt
    }
    const quiet =
      quietTurnItemIds.has(item.itemId) &&
      turn !== null &&
      readAgentJournalTurnOutcome(turn) === 'success'
    if (!quiet && !commands.has(item.itemId) && !isJournalSqlNoWorkWakeTurn(state.scope, item)) {
      return undefined
    }
  }
  return undefined
}
