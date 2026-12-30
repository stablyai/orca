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
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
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
  reply?: JournalStatusItem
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

type ResolvedAssistant = {
  assistant: string
  quietAnswer: boolean
  quietFallback?: JournalQuietFallback
}

const turnOf = ({ item }: JournalStatusItem): string | undefined =>
  item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined

function isFoldedMail(row: JournalStatusItem | undefined): boolean {
  const body = row?.item.body
  const mail = body?.kind === 'message' && orchestrationMailNotice(body.from)
  return !!mail && mail.messages.length > 1
}

/** The settled latest turn's quiet marker, when a newer outside user or mail row hides it. */
function hiddenQuietMarker(
  input: QuietSqlInput
): { marker: JournalStatusItem; onlyFoldedMail: boolean } | undefined {
  const { selects, floor, commands, bodyOf, blockingUser, latestRequest, latestTurnOrdinal } = input
  if (
    latestRequest?.kind !== 'turn' ||
    latestRequest.turnState === 'running' ||
    latestRequest.outcome !== 'success' ||
    !latestTurnOrdinal
  ) {
    return undefined
  }
  const turnItemId = latestTurnOrdinal.itemId
  if (blockingUser && turnOf(blockingUser) === turnItemId) {
    return undefined
  }
  for (const row of selects({ kind: 'assistant-prose', turnItemId, floor })) {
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
    if (!isQuietAssistantRow(row.item, prose)) {
      return undefined
    }
    let onlyFoldedMail = isFoldedMail(blockingUser)
    for (const user of selects({
      kind: 'users',
      after: row.position,
      before: blockingUser?.position,
      floor
    })) {
      if (turnOf(user) === turnItemId) {
        return undefined
      }
      onlyFoldedMail &&= isFoldedMail(user)
    }
    return { marker: row, onlyFoldedMail }
  }
  return undefined
}

/** The newest answer that said something before a bot's quiet marker, in the whole chat or only in `turnItemId`. */
function newestAnswerBefore(
  quietMarker: JournalStatusItem,
  input: QuietSqlInput,
  turnItemId?: string
): ResolvedAssistant {
  const { selects, floor, commands, bodyOf } = input
  const markers = new Map<string, JournalStatusItem>()
  const markedTurnItemId = turnOf(quietMarker)
  if (markedTurnItemId !== undefined) {
    markers.set(markedTurnItemId, quietMarker)
  }
  let quietFallback: JournalQuietFallback | undefined
  let quietTurn: QuietTurn | undefined
  for (const row of selects({ kind: 'assistant-prose', turnItemId, floor })) {
    const prose = isStructuredAgentSessionCommandRow(row.item, commands)
      ? ''
      : latestStructuredAgentSessionAssistantMessage([row.item], bodyOf)
    if (!prose.trim()) {
      continue
    }
    const rowTurnItemId = turnOf(row)
    if (isQuietAssistantRow(row.item, prose)) {
      if (rowTurnItemId !== undefined && !markers.has(rowTurnItemId)) {
        markers.set(rowTurnItemId, row)
      }
      continue
    }
    quietFallback ??= { reply: row, quietTurnItemIds: new Set(markers.keys()) }
    if (quietTurn && quietTurn.turnItemId !== rowTurnItemId) {
      const assistant = quietTurn.preview()
      if (assistant) {
        return { assistant, quietAnswer: true, quietFallback }
      }
      quietTurn = undefined
    }
    const marker = rowTurnItemId === undefined ? undefined : markers.get(rowTurnItemId)
    if (rowTurnItemId !== undefined && marker) {
      quietTurn ??= new QuietTurn(input, rowTurnItemId, marker)
    }
    if (!quietTurn) {
      return { assistant: prose, quietAnswer: true, quietFallback }
    }
    if (quietTurn.answers(row, prose)) {
      // Only the newest marker's turn says whether this reply was quiet; a late marker also passes newer quiet turns.
      const quietAnswer = quietTurn.marker !== quietMarker || markers.size > 1
      return { assistant: prose, quietAnswer, quietFallback }
    }
  }
  if (
    turnItemId === undefined &&
    !quietFallback &&
    markedTurnItemId !== undefined &&
    input.latestTurnOrdinal &&
    markers.has(input.latestTurnOrdinal.itemId)
  ) {
    quietFallback = { quietTurnItemIds: new Set(markers.keys()) }
  }
  return { assistant: quietTurn?.preview() ?? '', quietAnswer: true, quietFallback }
}

export function resolveQuietSqlAssistant(input: QuietSqlInput): ResolvedAssistant {
  const { assistant, assistantRow, latestTurnOrdinal } = input
  if (!assistantRow) {
    const hidden = hiddenQuietMarker(input)
    const quietAnswer =
      !!hidden && newestAnswerBefore(hidden.marker, input, latestTurnOrdinal?.itemId).quietAnswer
    // A later prompt hides the preview. Folded mail can still keep the prior unread clock.
    const quietFallback =
      quietAnswer && hidden.onlyFoldedMail
        ? newestAnswerBefore(hidden.marker, input).quietFallback
        : undefined
    return { assistant: '', quietAnswer, ...(quietFallback ? { quietFallback } : {}) }
  }
  if (!isQuietAssistantRow(assistantRow.item, assistant)) {
    return { assistant, quietAnswer: false }
  }
  const { quietFallback, ...answer } = newestAnswerBefore(assistantRow, input)
  return { ...answer, ...(answer.quietAnswer && quietFallback ? { quietFallback } : {}) }
}

/** A visual, card or other non-text block, which the prose reads leave out. */
function showsMoreThanProse(item: JournalStatusItem['item']): boolean {
  return (
    item.body.kind !== 'message' ||
    !hasOnlyPlainTextBlocks(item.body.blocks) ||
    withoutCodexAutomationCardBlocks(item) !== item
  )
}

/** End of the last shown reply, or zero if there was none. Only successful quiet turns may follow. */
export function readJournalSqlQuietReplyEndedAt(
  state: JournalSqlStatusContext,
  floor: number,
  fallback: JournalQuietFallback | undefined,
  statusStartedAt = 0
): number | undefined {
  if (!fallback) {
    return undefined
  }
  const { reply, quietTurnItemIds } = fallback
  const replyTurnId = reply && turnOf(reply)
  if (reply && replyTurnId === undefined) {
    return undefined
  }
  const after = reply?.position
  const unknownUsers = state.select({ kind: 'users', unknown: true, after, floor })
  const refusedSend = state.failedItems(floor)[Symbol.iterator]().next().value
  if (
    unknownUsers[Symbol.iterator]().next().value ||
    (refusedSend && (!after || compareJournalStatusPositions(refusedSend.position, after) > 0))
  ) {
    return undefined
  }
  const commands = commandTurnsByBody(agentSessionCurrentContextBody(state.displayed, floor))
  let shownTurn: QuietSqlInput['latestTurnOrdinal']
  let attentionTurnAt = 0
  for (const row of state.select({ kind: 'turns', root: true, floor })) {
    const { item } = row
    const displayed = state.displayed(item.itemId)
    const turn = readAgentJournalTurn(displayed?.body)
    if (item.itemId === replyTurnId) {
      const endedAt =
        displayed && turn && turn.state !== 'running' ? turnEndedAt(displayed, turn) : undefined
      if (endedAt === undefined || endedAt >= statusStartedAt) {
        return undefined
      }
      shownTurn = { itemId: item.itemId, ordinal: row.position.ordinal }
      attentionTurnAt = endedAt
      break
    }
    const quiet =
      quietTurnItemIds.has(item.itemId) &&
      turn !== null &&
      readAgentJournalTurnOutcome(turn) === 'success'
    if (!quiet && !commands.has(item.itemId) && !isJournalSqlNoWorkWakeTurn(state.scope, item)) {
      return undefined
    }
  }
  if (reply && !shownTurn) {
    return undefined
  }
  for (const { item, position } of state.select({
    kind: 'assistant-output',
    afterTurn: shownTurn,
    floor
  })) {
    // Cards have no turn, so one from the shown reply's own turn is told by its place.
    if (
      after &&
      item.body.kind !== 'message' &&
      compareJournalStatusPositions(position, after) < 0
    ) {
      continue
    }
    if (!isStructuredAgentSessionCommandRow(item, commands) && showsMoreThanProse(item)) {
      return undefined
    }
  }
  return attentionTurnAt
}
