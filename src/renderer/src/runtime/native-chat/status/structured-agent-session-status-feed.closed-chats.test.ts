import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionClosedChat } from '../../../../../shared/agent-session/agent-session-wire'

const mocks = vi.hoisted(() => ({
  opened: new Array<{ onEvent: (event: unknown) => void; onError: (error: unknown) => void }>()
}))
vi.mock('../requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: async (
    _target: unknown,
    onEvent: (event: unknown) => void,
    onError: (error: unknown) => void
  ) => {
    mocks.opened.push({ onEvent, onError })
    return { unsubscribe: () => {} }
  }
}))

const { getStructuredAgentSessionStatusFeed, resetStructuredAgentSessionStatusFeedsForTests } =
  await import('./structured-agent-session-status-feed')

const chat = (sessionId: string, workspaceId: string, createdAt: number) =>
  ({
    sessionId,
    workspaceId,
    agent: 'claude',
    createdAt,
    closedAt: createdAt + 1,
    prompt: sessionId
  }) satisfies AgentSessionClosedChat

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  resetStructuredAgentSessionStatusFeedsForTests()
  mocks.opened.length = 0
  vi.useRealTimers()
})

it('keeps each workspace list as the host last gave it', async () => {
  const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' })
  feed.activate()
  await vi.advanceTimersByTimeAsync(0)
  const listed = (workspaceId: string) =>
    feed.getClosedChats(workspaceId).map((entry) => entry.sessionId)
  const send = (event: unknown) => mocks.opened.at(-1)!.onEvent(event)

  send({
    type: 'snapshot',
    sessions: [],
    closedChats: [chat('late', 'one', 20), chat('early', 'one', 10), { sessionId: 'broken' }]
  })
  send({ type: 'snapshot', sessions: [], namingActiveSessionIds: [] })
  expect(listed('one')).toEqual(['early', 'late'])

  send({ type: 'closed-chats', upsert: [chat('late', 'two', 20)], gone: [] })
  expect([listed('one'), listed('two')]).toEqual([['early'], ['late']])
  send({ type: 'closed-chats', upsert: [], gone: ['early'] })
  expect(listed('one')).toEqual([])

  mocks.opened.at(-1)!.onError(new Error('lost'))
  expect(listed('two')).toEqual(['late'])

  await vi.advanceTimersByTimeAsync(5_000)
  send({ type: 'snapshot', sessions: [] })
  expect(listed('two')).toEqual([])
})

it('asks a host without Native Chat once until a chat there needs the feed', async () => {
  const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' })
  feed.followPassively()
  await vi.advanceTimersByTimeAsync(0)
  mocks.opened[0].onError({
    data: {
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'hostDisabled' }
      }
    }
  })
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(mocks.opened).toHaveLength(1)

  feed.activate()
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.opened).toHaveLength(2)
})
