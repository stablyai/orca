import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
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
const ROWS = 40

/** Shows a chat of about 2 MB at its end, then leaves it. */
function visitChat(sessionId: string): void {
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
    items: Array.from({ length: ROWS }, (_, index) => ({
      itemId: `row-${index + 1}`,
      sequence: index + 1,
      revision: 1,
      observedAt: index + 1,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'x'.repeat(23_000) }]
      }
    })),
    removedItemIds: [],
    submissions: [],
    window: { oldest: { epoch: 'epoch-1', sequence: 1 }, newest, nextCursor: newest },
    liveCursor: newest,
    hasOlder: false,
    hasNewer: false,
    latestTurn: null
  })
  leave()
}

afterEach(resetStructuredAgentSessionReadOwnersForTests)

it('keeps the last twenty chats, older ones shortened, but whole the one a view was opening meanwhile', () => {
  const visited = Array.from({ length: 22 }, (_, index) => `large-${index}`)
  visitChat('opened')
  const opening = getSpeculativeStructuredAgentSessionReadOwner('opened', LOCAL)
  visited.forEach(visitChat)

  const keptRows = (sessionId: string): number =>
    getSpeculativeStructuredAgentSessionReadOwner(sessionId, LOCAL).getSnapshot().state.items.length
  expect(visited.map(keptRows)).toEqual([
    ...Array.from({ length: 2 }, () => 0),
    ...Array.from({ length: 14 }, () => 10),
    ...Array.from({ length: 6 }, () => ROWS)
  ])
  expect(opening.getSnapshot().state.items).toHaveLength(ROWS)

  const close = opening.retain()

  expect(findStructuredAgentSessionReadOwner('opened', LOCAL)).toBe(opening)
  expect(opening.getSnapshot().state.items).toHaveLength(ROWS)
  close()
})
