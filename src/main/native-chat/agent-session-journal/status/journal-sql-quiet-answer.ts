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

const END_OF_JOURNAL: JournalStatusPosition = {
  sequence: Number.MAX_SAFE_INTEGER,
  sequenceIndex: Number.MAX_SAFE_INTEGER,
  ordinal: Number.MAX_SAFE_INTEGER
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
}): { assistant: string; quietAnswer: boolean } {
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
  /** The quiet marker ending the turn being read; prose before its work there is not an answer. */
  let marker = assistantRow
  let asked = ''
  /** An unsuccessful turn keeps its newest words when nothing in it counts. */
  let unfinished = ''
  let onlyCommentary = false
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
    const scope = marker?.item.turnScope
    const sameTurn =
      scope?.kind === 'turn' &&
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === scope.turnItemId
    if (!sameTurn && (asked || unfinished)) {
      break
    }
    if (isQuietAssistantRow(item, prose)) {
      if (!sameTurn) {
        marker = { item, position }
        onlyCommentary = false
        nextTurnLoaded = false
        boundaries = boundary = nextBoundary = undefined
      }
      continue
    }
    if (!marker || scope?.kind !== 'turn' || !sameTurn) {
      assistant = prose
      break
    }
    let answer = false
    if (!onlyCommentary) {
      // Execution turns run serially, even when local commands interleave with an active turn.
      if (!nextTurnLoaded) {
        nextTurn = selects({ kind: 'next-execution-turn', after: marker.position })
          [Symbol.iterator]()
          .next().value
        nextTurnLoaded = true
      }
      if (boundaries === undefined) {
        answer = !markerFollowsWork(
          selects({
            kind: 'tools',
            after: position,
            before: nextTurn?.position,
            turnItemId: scope.turnItemId
          })
        )
        if (!answer) {
          // A wakeup after the marker can end the reply's step too.
          boundaries = selects({
            kind: 'reply-boundaries',
            turnItemId: scope.turnItemId,
            before: nextTurn?.position ?? END_OF_JOURNAL,
            ...(latestTurnOrdinal?.itemId === scope.turnItemId
              ? { afterOrdinal: latestTurnOrdinal.ordinal }
              : {}),
            floor
          })[Symbol.iterator]()
          boundary = boundaries.next().value?.position
          onlyCommentary = !boundary
        }
      }
      if (!answer && boundaries) {
        // Both iterators descend in order: advance past boundaries after this prose to find the nearest one.
        while (boundary && compareJournalStatusPositions(boundary, position) > 0) {
          nextBoundary = boundary
          boundary = boundaries.next().value?.position
        }
        answer =
          nextBoundary !== undefined &&
          compareJournalStatusPositions(nextBoundary, position) > 0 &&
          !markerFollowsWork(
            selects({
              kind: 'tools',
              after: position,
              before: nextBoundary,
              turnItemId: scope.turnItemId
            })
          )
        onlyCommentary = !answer && !boundary
      }
    }
    if (answer) {
      assistant = prose
      // Only a boundary ahead of the marker unquiets the turn; a later wakeup stays quiet.
      if (
        marker === assistantRow &&
        (!nextBoundary || compareJournalStatusPositions(nextBoundary, marker.position) < 0)
      ) {
        quietAnswer = false
      }
      break
    }
    if (readAgentJournalTurn(bodyOf(scope.turnItemId) ?? undefined)?.outcome !== 'success') {
      unfinished ||= prose
    } else if (questionAskedWithoutWaiting(item.body) !== undefined) {
      // A question asked without waiting is never commentary.
      asked ||= prose
    }
  }
  return { assistant: keepAssistant ? asked || assistant || unfinished : '', quietAnswer }
}
