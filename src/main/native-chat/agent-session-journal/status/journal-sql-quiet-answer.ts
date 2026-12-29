import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  latestStructuredAgentSessionAssistantMessage,
  type StructuredAgentSessionLatestRequest
} from '#shared/agent-session/requests/structured-agent-session-latest-request'
import { isStructuredAgentSessionCommandRow } from '#shared/agent-session/requests/structured-agent-session-command-entry'
import { codexBrowserCompletionTitle } from '#shared/agent-session/journal/codex-browser-completion'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isQuietAssistantRow } from '#shared/agent-session/requests/structured-agent-session-assistant-prose'
import { questionAskedWithoutWaiting } from '#shared/agent-session/requests/structured-agent-session-turn-reply'
import {
  extendTaskTeardown,
  type TaskTeardownSuffix
} from '#shared/agent-session/requests/turn-reply-task-teardown'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import {
  compareJournalStatusPositions,
  type JournalStatusItem,
  type JournalStatusPosition
} from './journal-status-items'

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

export function resolveQuietSqlAssistant(input: QuietSqlInput): {
  assistant: string
  quietAnswer: boolean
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
  const rows = selects({
    kind: 'assistant-prose',
    ...(keepAssistant ? {} : { turnItemId: latestTurnOrdinal?.itemId }),
    floor
  })[Symbol.iterator]()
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
  return { assistant: keepAssistant ? assistant : '', quietAnswer }
}
