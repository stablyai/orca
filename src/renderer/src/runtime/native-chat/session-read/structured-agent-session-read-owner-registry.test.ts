import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  findStructuredAgentSessionReadOwner,
  resetStructuredAgentSessionReadOwnersForTests
} from './structured-agent-session-read-owner-registry'
import {
  getSpeculativeStructuredAgentSessionReadOwner,
  getStructuredAgentSessionReadOwner
} from './structured-agent-session-read-owner'

vi.mock('./structured-agent-session-read-transport', () => ({
  startStructuredAgentSessionReadTransport: () => ({
    flush: () => {},
    dispose: () => {},
    captureHistoryReadGuard: () => () => false
  })
}))

const LOCAL = { kind: 'local' } as const
function row(sequence: number, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId: `row-${sequence}`, sequence, revision: 1, observedAt: sequence, body }
}

/** Shows a chat from an older host, whose open questions only its rows hold, then leaves it. */
function visitChat(
  sessionId: string,
  {
    rows,
    textLength,
    openQuestionAt
  }: { rows: number; textLength: number; openQuestionAt?: number }
): void {
  const owner = getStructuredAgentSessionReadOwner(sessionId, LOCAL)
  const leave = owner.activate({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
    getState: () => ({ settings: {} }) as AppState,
    subscribeRetryNow: () => () => {},
    showsReplyText: true
  })
  const leaveHistory = owner.retainHistory()
  const newest = { epoch: 'epoch-1', sequence: rows }
  owner.publishCreated({
    sessionId,
    epoch: 'epoch-1',
    fence: 1,
    direction: 'tail',
    items: Array.from({ length: rows }, (_, index) =>
      index + 1 === openQuestionAt
        ? row(index + 1, {
            kind: 'question',
            question: 'Which one?',
            options: [],
            resolution: {
              state: 'pending',
              selectedOptionId: null,
              resolvedBy: null,
              resolvedAt: null
            }
          })
        : row(index + 1, {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'x'.repeat(textLength) }]
          })
    ),
    removedItemIds: [],
    submissions: [],
    window: { oldest: { epoch: 'epoch-1', sequence: 1 }, newest, nextCursor: newest },
    liveCursor: newest,
    hasOlder: false,
    hasNewer: false,
    latestTurn: null
  })
  // Left scrolled up when a question waits there, else at the end.
  owner.keepPageFrom(openQuestionAt === undefined ? rows - 5 : null)
  leaveHistory(openQuestionAt !== undefined)
  leave()
}

afterEach(resetStructuredAgentSessionReadOwnersForTests)

it('keeps sixteen large chats, and one reader for a chat dropped while its view is opening', () => {
  const large = { rows: 40, textLength: 23_000 }
  const visited = Array.from({ length: 30 }, (_, index) => `large-${index}`)
  visitChat('large-0', large)
  const opening = getSpeculativeStructuredAgentSessionReadOwner('large-0', LOCAL)
  visited.slice(1).forEach((sessionId) => visitChat(sessionId, large))

  const keptRows = (sessionId: string): number | undefined =>
    findStructuredAgentSessionReadOwner(sessionId, LOCAL)?.getSnapshot().state.items.length
  const kept = visited.map(keptRows)
  expect(kept[0]).toBeUndefined()
  expect(kept.slice(-6)).toEqual([40, 40, 40, 40, 40, 40])
  expect(kept.slice(-22, -6)).toEqual(Array.from({ length: 16 }, () => 10))

  const close = opening.retain()

  expect(findStructuredAgentSessionReadOwner('large-0', LOCAL)).toBe(opening)
  expect(opening.getSnapshot().state.items.at(-1)?.sequence).toBe(40)
  close()
})

it('keeps a question waiting over 300 rows up when a large chat is left after it', () => {
  visitChat('asking', { rows: 1000, textLength: 10, openQuestionAt: 11 })
  visitChat('large', { rows: 85, textLength: 47_500 })
  visitChat('small', { rows: 5, textLength: 10 })

  const state = findStructuredAgentSessionReadOwner('asking', LOCAL)?.getSnapshot().state
  expect(state?.items.find((item) => item.body.kind === 'question')?.sequence).toBe(11)
})
