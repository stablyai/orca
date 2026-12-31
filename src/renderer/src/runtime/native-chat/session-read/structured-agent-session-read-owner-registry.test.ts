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
const ROWS = 100
const ROW_TEXT = 'x'.repeat(10_000)

function row(sequence: number, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId: `row-${sequence}`, sequence, revision: 1, observedAt: sequence, body }
}

/** Shows a chat of about 2 MB from an older host, scrolled to its end, then leaves it. */
function visitChat(sessionId: string, openQuestionAt?: number): void {
  const owner = getStructuredAgentSessionReadOwner(sessionId, LOCAL)
  const leave = owner.activate({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
    getState: () => ({ settings: {} }) as AppState,
    subscribeRetryNow: () => () => {},
    showsReplyText: true
  })
  const newest = { epoch: 'epoch-1', sequence: ROWS }
  owner.publishCreated({
    sessionId,
    epoch: 'epoch-1',
    fence: 1,
    direction: 'tail',
    items: Array.from({ length: ROWS }, (_, index) =>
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
            blocks: [{ type: 'text', text: ROW_TEXT }]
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
  owner.keepPageFrom(ROWS - 5)
  leave()
}

afterEach(resetStructuredAgentSessionReadOwnersForTests)

it('keeps one reader for a chat that is dropped while its view is opening', () => {
  visitChat('reopened')
  const opening = getSpeculativeStructuredAgentSessionReadOwner('reopened', LOCAL)
  for (let index = 0; index < 20; index += 1) {
    visitChat(`later-${index}`)
  }
  expect(findStructuredAgentSessionReadOwner('reopened', LOCAL)).toBeUndefined()

  const close = opening.retain()

  expect(findStructuredAgentSessionReadOwner('reopened', LOCAL)).toBe(opening)
  expect(opening.getSnapshot().state.items.at(-1)?.sequence).toBe(ROWS)
  close()
})

it('keeps an open question of an older host, which only its rows hold, when shortened', () => {
  visitChat('asking', 10)
  const owner = findStructuredAgentSessionReadOwner('asking', LOCAL)

  owner?.trimToLeftPage()

  const items = owner?.getSnapshot().state.items
  expect(items?.some((item) => item.body.kind === 'question')).toBe(true)
})
