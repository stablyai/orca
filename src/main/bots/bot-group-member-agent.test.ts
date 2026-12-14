import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import SyncDatabase from '../sqlite/sync-database'
import type { BotGroupRuntime } from './bot-group-runtime'
import {
  rebuildGroupMembersForAgent,
  roomsNeedingAgent,
  retryMismatchedGroupMembers,
  withSwappedBotGroupMember
} from './bot-group-member-agent'
import { BotGroupStore } from './bot-group-store'

const { startChat, closeChat, readJournal, getConversation } = vi.hoisted(() => ({
  startChat: vi.fn(
    async (_runtime: unknown, _bot: Bot, options: { sessionId: string }) => options.sessionId
  ),
  closeChat: vi.fn(),
  readJournal: vi.fn(),
  getConversation: vi.fn()
}))

vi.mock('./bot-mail-chat', () => ({ closeMemberChat: closeChat }))
vi.mock('./bot-chat-session', () => ({
  startBotSession: startChat,
  requireStructuredHost: async () => ({
    deps: { store: { readOnly: false, getConversation } },
    journalReads: async (sessionId: string) => ({ operationWindow: () => readJournal(sessionId) })
  })
}))

const UPDATED_BOT: Bot = {
  id: 'bot-0',
  name: 'Reviewer',
  hostId: 'local',
  folder: 'reviewer',
  folderWorkspaceId: 'fw-1',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const GROUP: BotGroup = {
  id: 'room-1',
  name: 'Release',
  hostId: 'local',
  revision: 3,
  folder: '/work/release',
  folderWorkspaceId: 'folder:release',
  createdAt: 0,
  members: [
    { botId: 'bot-0', sessionId: 'bot-group-member-old', stoppedThroughSequence: 8 },
    { botId: 'bot-1', sessionId: 'bot-group-member-peer' }
  ],
  threads: [
    {
      id: 'thread-1',
      createdAt: 0,
      members: [
        { botId: 'bot-0', sessionId: 'bot-group-member-old-thread' },
        { botId: 'bot-1', sessionId: 'bot-group-member-peer-thread' }
      ]
    }
  ],
  replyMode: { kind: 'all' }
}

const rooms = (agent: () => Bot['agent'] = () => 'codex') => {
  const store = new BotGroupStore(new SyncDatabase(':memory:'))
  store.put(GROUP)
  const runtime = { bots: { list: () => [{ ...UPDATED_BOT, agent: agent() }] } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these fields are the ones read by the replacement path.
  return {
    store,
    runtime,
    queues: new Map(),
    changed() {},
    named: (group: BotGroup) => group
  } as unknown as BotGroupRuntime
}

describe("moving a bot's agent through its rooms", () => {
  it("replaces that bot's member in the original room and leaves the others alone", () => {
    const next = withSwappedBotGroupMember(GROUP, undefined, 'bot-0', {
      botId: 'bot-0',
      sessionId: 'bot-group-member-new'
    })
    expect(next.revision).toBe(4)
    expect(next.members).toEqual([
      {
        botId: 'bot-0',
        sessionId: 'bot-group-member-new',
        stoppedThroughSequence: 8,
        automationSessionIds: ['bot-group-member-old']
      },
      { botId: 'bot-1', sessionId: 'bot-group-member-peer' }
    ])
    // The room still opens the chat that left it.
    expect(next.formerSessionIds).toEqual(['bot-group-member-old'])
    // Another room of the group keeps the chat it already has.
    expect(next.threads?.[0].members[0].sessionId).toBe('bot-group-member-old-thread')
    expect(next.threads?.[0].formerSessionIds).toBeUndefined()
  })

  it("replaces it in a thread, leaving the original room's member", () => {
    const next = withSwappedBotGroupMember(GROUP, 'thread-1', 'bot-0', {
      botId: 'bot-0',
      sessionId: 'bot-group-member-new-thread'
    })
    expect(next.revision).toBe(4)
    expect(next.members[0].sessionId).toBe('bot-group-member-old')
    expect(next.threads?.[0].members[0].sessionId).toBe('bot-group-member-new-thread')
    expect(next.threads?.[0].formerSessionIds).toEqual(['bot-group-member-old-thread'])
    expect(next.members).toHaveLength(2)
  })

  it('changes nothing when the room already has that session for the bot', () => {
    const same = withSwappedBotGroupMember(GROUP, undefined, 'bot-0', {
      botId: 'bot-0',
      sessionId: 'bot-group-member-old'
    })
    expect(same.members).toEqual(GROUP.members)
    expect(same.formerSessionIds).toBeUndefined()
  })

  it('lists each room the bot is in, and none it is not', () => {
    expect(roomsNeedingAgent(rooms(), 'bot-0')).toEqual([
      { groupId: 'room-1', threadId: undefined },
      { groupId: 'room-1', threadId: 'thread-1' }
    ])
    expect(roomsNeedingAgent(rooms(), 'bot-absent')).toEqual([])
  })

  it('resolves a saved automation across successive swaps only while its bot remains a member', () => {
    const { store } = rooms()
    const replaced = withSwappedBotGroupMember(GROUP, 'thread-1', 'bot-0', {
      botId: 'bot-0',
      sessionId: 'next'
    })
    const latest = withSwappedBotGroupMember(replaced, 'thread-1', 'bot-0', {
      botId: 'bot-0',
      sessionId: 'latest'
    })
    store.put(latest)
    const saved = 'bot-group-member-old-thread'
    expect(store.automationMemberOf('bot-0', saved)?.member.sessionId).toBe('latest')
    expect(store.automationMemberOf('bot-1', saved)).toBeNull()
    expect(store.memberOf(saved)).toBeNull()
    store.put({
      ...latest,
      threads: [{ ...latest.threads![0], members: [{ botId: 'bot-0', sessionId: 'rejoined' }] }]
    })
    expect(store.automationMemberOf('bot-0', saved)).toBeNull()
  })

  it('continues replacing independent rooms after a journal fails', async () => {
    closeChat.mockReset().mockResolvedValue(undefined)
    readJournal.mockReset().mockImplementation(async (sessionId: string) => {
      if (sessionId === 'bot-group-member-old') {
        throw new Error('Journal unavailable')
      }
      return { snapshot: { items: [], submissions: [] } }
    })
    const groups = rooms()
    await expect(rebuildGroupMembersForAgent(groups, UPDATED_BOT)).rejects.toThrow(AggregateError)
    const current = groups.store.get(GROUP.id)
    expect(current.members[0].sessionId).toBe('bot-group-member-old')
    expect(current.threads?.[0].members[0].sessionId).not.toBe('bot-group-member-old-thread')
    const closed = closeChat.mock.calls.map(([, member]) => member.sessionId)
    expect(closed).toHaveLength(2)
    expect(closed).toContain('bot-group-member-old-thread')
    expect(closed).not.toContain(current.members[0].sessionId)
    expect(closed).not.toContain(current.threads?.[0].members[0].sessionId)
  })

  it('recovers only a persisted room chat still on the previous agent at startup', async () => {
    const groups = rooms()
    getConversation.mockImplementation((id: string) => ({
      provider: id === 'bot-group-member-old' ? 'claude' : 'codex'
    }))
    closeChat.mockReset().mockResolvedValue(undefined)
    readJournal.mockReset().mockResolvedValue({ snapshot: { items: [], submissions: [] } })
    await retryMismatchedGroupMembers(groups)
    const current = groups.store.get(GROUP.id)
    expect(current.members[0].sessionId).not.toBe('bot-group-member-old')
    expect(current.threads?.[0].members).toEqual(GROUP.threads?.[0].members)
    await retryMismatchedGroupMembers(groups)
    expect(groups.store.get(GROUP.id)).toEqual(current)
  })

  it('restarts a pending replacement with the latest saved launch, then uses it for later rooms', async () => {
    let model = 'first'
    const groups = rooms()
    vi.spyOn(groups.runtime.bots, 'list').mockImplementation(() => [
      { ...UPDATED_BOT, launch: { model } }
    ])
    startChat.mockClear()
    closeChat.mockReset().mockResolvedValue(undefined)
    readJournal.mockReset().mockImplementation(async () => {
      model = 'updated'
      return { snapshot: { items: [], submissions: [] } }
    })
    await rebuildGroupMembersForAgent(groups, UPDATED_BOT)
    const starts = startChat.mock.calls
    expect(starts.map(([, bot]) => bot.launch?.model)).toEqual(['first', 'updated', 'updated'])
    expect(closeChat.mock.calls.map(([, member]) => member.sessionId)).toContain(
      starts[0][2].sessionId
    )
    const saved = groups.store.get(GROUP.id)
    expect(saved.members[0].sessionId).toBe(starts[1][2].sessionId)
    expect(saved.threads?.[0].members[0].sessionId).toBe(starts[2][2].sessionId)
  })

  it('discards a candidate if the saved agent changes while its journal is read', async () => {
    let currentAgent: Bot['agent'] = 'codex'
    closeChat.mockReset().mockResolvedValue(undefined)
    readJournal.mockReset().mockImplementation(async () => {
      currentAgent = 'claude'
      return { snapshot: { items: [], submissions: [] } }
    })
    const groups = rooms(() => currentAgent)
    await rebuildGroupMembersForAgent(groups, UPDATED_BOT)
    expect(groups.store.get(GROUP.id)).toEqual(GROUP)
    expect(closeChat).toHaveBeenCalledOnce()
    expect(closeChat.mock.calls[0][1].sessionId).not.toBe('bot-group-member-old')
  })
})
