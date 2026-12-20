import { expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'
import { targets } from './bot-chat-target-list'

const pending = vi.hoisted(() => vi.fn<() => { turn: { sessionId: string } }[]>(() => []))
vi.mock('../../../bots/bot-group-runtime', () => ({
  runtimeBotGroups: () => ({
    store: {
      pending,
      memberOf: (id: string) =>
        ['seat', 'other'].includes(id) ? { group: { id: 'room' }, member: { botId: 'bot' } } : null,
      list() {
        return [this.get()]
      },
      get: () => ({
        id: 'room',
        name: 'Review',
        members: [{ botId: 'bot', sessionId: 'seat' }],
        threads: [{ id: 'thread', members: [{ botId: 'bot', sessionId: 'other' }] }]
      })
    }
  })
}))
vi.mock('./bots-chats', () => ({
  readBotChatsNow: () => [{ id: 'home', home: true }, { id: 'seat' }, { id: 'other' }]
}))
vi.mock('../../orchestration/addressing/session-lineage/structured-session-lineage', () => ({
  readAgentSessionRecordStore: () => ({}),
  resolveLineageRunningSession: (_store: unknown, sessionId: string) => ({
    kind: 'here',
    sessionId,
    record: {
      provider: 'codex',
      currentFence: 1,
      ownerObservation: {},
      conversationCommand: { command: 'clear', phase: 'committed', state: 'completed' }
    }
  })
}))

it('invalidates member and whole-bot previews as soon as a room reserves a turn', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: targets reads these runtime ports only. Session history and room storage are mocked above.
  const ctx = {
    runtime: {
      bots: {
        list: () => [
          { id: 'bot', name: 'Scout', agent: 'codex', avatar: null, chatSessionId: 'home' }
        ]
      },
      listProjects: () => []
    }
  } as unknown as RpcContext
  const before = targets(ctx)
  expect(before.map((c) => [c.id, c.scope])).toEqual([
    ['home', 'home'],
    ['seat', 'group'],
    ['other', 'group']
  ])
  expect(targets(ctx, 'seat')[0].revision).toBe(before[1].revision)
  expect(targets(ctx, 'other', before[2])[0].revision).toBe(before[2].revision)
  pending.mockReturnValue([{ turn: { sessionId: 'seat' } }])
  const reserved = targets(ctx)
  expect(targets(ctx, 'seat', before[1])[0].state).toBe('busy')
  expect(reserved.map((c) => c.state)).toEqual(['idle', 'busy', 'idle'])
  expect(reserved[0].botRevision).not.toBe(before[0].botRevision)
  expect(targets(ctx, 'seat')[0].revision).not.toBe(before[1].revision)
  pending.mockReturnValue([])
  expect(targets(ctx, 'seat')[0].state).toBe('idle')
})
