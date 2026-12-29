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

/** The older reply a quiet answer still shows, and the turns after it whose newest prose is the quiet marker. */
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

export function resolveQuietSqlAssistant(input: {
  selects: JournalSqlStatusContext['select']
  floor: number
  commands: Pick<ReadonlySet<string>, 'has'>
  bodyOf: (id: string) => AgentJournalItemBody | null
  assistant: string
  assistantRow: JournalStatusItem | undefined
  blockingUser: JournalStatusItem | undefined
  latestRequest: StructuredAgentSessionLatestRequest | null
  latestTurnOrdinal: { itemId: string; ordinal: number } | undefined
}): { assistant: string; quietAnswer: boolean; quietFallback?: JournalQuietFallback } {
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
  let fallbackAssistant = ''
  let reply: JournalStatusItem | undefined
  const quietTurnItemIds = new Set<string>()
  let nextTurn: JournalStatusItem | undefined
  let nextTurnLoaded = false
  let boundaries: Iterator<JournalStatusItem> | undefined
  let boundary: JournalStatusPosition | undefined
  let nextBoundary: JournalStatusPosition | undefined
  for (const { item, position } of selects({
    kind: 'assistant-prose',
    ...(keepAssistant ? {} : { turnItemId: latestTurnOrdinal?.itemId }),
    floor
  })) {
    const prose = isStructuredAgentSessionCommandRow(item, commands)
      ? ''
      : latestStructuredAgentSessionAssistantMessage([item], bodyOf)
    if (!prose.trim()) {
      continue
    }
    if (isQuietAssistantRow(item, prose)) {
      if (item.turnScope?.kind === 'turn') {
        quietTurnItemIds.add(item.turnScope.turnItemId)
      }
      continue
    }
    if (!fallbackAssistant) {
      fallbackAssistant = prose
      reply = { item, position }
    }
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
      nextTurn = selects({ kind: 'next-execution-turn', after: assistantRow.position })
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
  return {
    assistant: keepAssistant ? assistant || fallbackAssistant : '',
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
