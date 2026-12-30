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

/** What unread is judged by: the newest words before a quiet answer, and the quiet turns after them. */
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

const END_OF_JOURNAL: JournalStatusPosition = {
  sequence: Number.MAX_SAFE_INTEGER,
  sequenceIndex: Number.MAX_SAFE_INTEGER,
  ordinal: Number.MAX_SAFE_INTEGER
}

/** Judges the words of a turn ending in the quiet `marker`, newest first. */
class QuietTurn {
  private newest = ''
  private asked = ''
  private boundaries: Iterator<JournalStatusItem> | undefined
  private boundary: JournalStatusPosition | undefined
  private nextBoundary: JournalStatusPosition | undefined
  private wokenPastMarker = false

  constructor(
    private readonly input: QuietSqlInput,
    readonly turnItemId: string,
    readonly marker: JournalStatusItem
  ) {}

  /** Whether these words are the turn's answer; if not, they may still be its `preview`. */
  answers({ item, position }: JournalStatusItem, prose: string): boolean {
    this.newest ||= prose
    if (questionAskedWithoutWaiting(item.body) !== undefined) {
      this.asked ||= prose
    }
    if (!this.boundaries) {
      // Execution turns run serially, even when local commands interleave with an active turn.
      const [nextTurn] = this.input.selects({
        kind: 'next-execution-turn',
        after: this.marker.position
      })
      if (!this.workFollows(position, nextTurn?.position)) {
        return true
      }
      this.readBoundaries(nextTurn?.position ?? END_OF_JOURNAL)
    } else if (!this.boundary) {
      return false
    }
    // Both iterators descend in order: advance past boundaries after this prose to find the nearest one.
    while (this.boundary && compareJournalStatusPositions(this.boundary, position) > 0) {
      this.nextBoundary = this.boundary
      this.advanceBoundary()
    }
    return this.nextBoundary !== undefined && !this.workFollows(position, this.nextBoundary)
  }

  /** What the turn shows without an answer; empty to look at earlier turns. */
  preview(): string {
    const turn = readAgentJournalTurn(this.input.bodyOf(this.turnItemId) ?? undefined)
    // A wakeup past the marker leaves the reply's step behind it, so its words stay shown.
    return turn?.outcome !== 'success' || this.wokenPastMarker ? this.newest : this.asked
  }

  private workFollows(after: JournalStatusPosition, before?: JournalStatusPosition): boolean {
    return markerFollowsWork(
      this.input.selects({ kind: 'tools', after, before, turnItemId: this.turnItemId })
    )
  }

  private readBoundaries(before: JournalStatusPosition): void {
    const { selects, latestTurnOrdinal, floor } = this.input
    this.boundaries = selects({
      kind: 'reply-boundaries',
      turnItemId: this.turnItemId,
      before,
      ...(latestTurnOrdinal?.itemId === this.turnItemId
        ? { afterOrdinal: latestTurnOrdinal.ordinal }
        : {}),
      floor
    })[Symbol.iterator]()
    this.advanceBoundary()
    while (
      this.boundary &&
      compareJournalStatusPositions(this.boundary, this.marker.position) > 0
    ) {
      this.wokenPastMarker = true
      this.advanceBoundary()
    }
  }

  private advanceBoundary(): void {
    this.boundary = this.boundaries?.next().value?.position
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
  let quietFallback: JournalQuietFallback | undefined
  const markers = new Map<string, JournalStatusItem>()
  if (assistantRow?.item.turnScope?.kind === 'turn') {
    markers.set(assistantRow.item.turnScope.turnItemId, assistantRow)
  }
  let quietTurn: QuietTurn | undefined
  for (const row of selects({
    kind: 'assistant-prose',
    ...(keepAssistant ? {} : { turnItemId: latestTurnOrdinal?.itemId }),
    floor
  })) {
    const { item } = row
    const prose = isStructuredAgentSessionCommandRow(item, commands)
      ? ''
      : latestStructuredAgentSessionAssistantMessage([item], bodyOf)
    if (!prose.trim()) {
      continue
    }
    const turnItemId = item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
    if (isQuietAssistantRow(item, prose)) {
      if (turnItemId !== undefined && !markers.has(turnItemId)) {
        markers.set(turnItemId, row)
      }
      continue
    }
    quietFallback ??= { reply: row, quietTurnItemIds: new Set(markers.keys()) }
    if (quietTurn && quietTurn.turnItemId !== turnItemId) {
      assistant = quietTurn.preview()
      quietTurn = undefined
      if (assistant) {
        break
      }
    }
    const marker = turnItemId === undefined ? undefined : markers.get(turnItemId)
    if (turnItemId !== undefined && marker) {
      quietTurn ??= new QuietTurn(input, turnItemId, marker)
    }
    if (!quietTurn || quietTurn.answers(row, prose)) {
      assistant = prose
      // Only the newest marker's turn says whether this reply was quiet; a late marker also passes newer quiet turns.
      quietAnswer = quietTurn?.marker !== assistantRow || markers.size > 1
      break
    }
  }
  assistant ||= quietTurn?.preview() ?? ''
  return {
    assistant: keepAssistant ? assistant : '',
    quietAnswer,
    ...(keepAssistant && quietAnswer && quietFallback ? { quietFallback } : {})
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
