import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { createBotGroup, createBotGroupThread } from './bot-group-membership'
import { readBotGroup } from './bot-group-delivery'
import { readBotGroupReplies } from './bot-group-transcript-read'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { setup, room as recoveryRoom } from './bot-group-recovery.test-fixture'
import { makeTestBot } from '../core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

const startedSessions = vi.hoisted(() => ({
  count: 0,
  byId: new Map<string, string>()
}))

vi.mock('../chats/bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  startBotSession: async (_runtime: unknown, bot: Bot, opts?: { sessionId?: string }) => {
    const id = opts?.sessionId ?? `bot-group-member-test-${++startedSessions.count}`
    startedSessions.byId.set(id, bot.agent)
    return id
  }
}))

vi.mock('../chats/bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: async () => {}
}))

vi.mock('../workspaces/bot-home-workspace', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  removeBotGroupHome: async () => {}
}))

function installFakeHost(providers: ReadonlyMap<string, string>): void {
  const host = {
    deps: {
      store: {
        getConversation: (sessionId: string) => {
          const provider = providers.get(sessionId)
          return provider ? { sessionId, provider } : undefined
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: groupMemberSessionAgent and withGroupMemberAgents only read deps.store.getConversation(sessionId)?.provider.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  startedSessions.count = 0
  startedSessions.byId.clear()
})

it('preserves each member session provider across bot agent changes, legacy reads, turns, and new threads', async () => {
  let bot: Bot = makeTestBot({ id: 'bot-a', name: 'Scout', agent: 'antigravity', hostId: 'local' })
  const { groups, store } = setup({
    parts: {
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [bot],
          createGroupHome: async (name: string) => ({
            folder: name.toLowerCase(),
            folderWorkspaceId: `folder:${name.toLowerCase()}`
          })
        }
      }
    },
    notifyBotGroupsChanged: () => {}
  })

  const created = await createBotGroup(groups, { name: 'Crew', botIds: [bot.id] })
  const originalSessionId = created.members[0]!.sessionId
  expect(created.members[0]?.agent).toBe('antigravity')

  const legacySessionId = 'bot-group-member-legacy'
  store.put({
    ...recoveryRoom('legacy-room'),
    members: [{ botId: bot.id, sessionId: legacySessionId }]
  })
  startedSessions.byId.set(legacySessionId, 'antigravity')

  // Bot settings switch from antigravity to codex while existing sessions stay on antigravity.
  bot = { ...bot, agent: 'codex' }
  installFakeHost(startedSessions.byId)

  expect(readBotGroup(groups, created.id).group.members[0]?.agent).toBe('antigravity')
  expect(
    readBotGroupReplies(groups, created.id, undefined, { first: 1, last: 1, throughId: 0 }).group
      .members[0]?.agent
  ).toBe('antigravity')
  expect(readBotGroup(groups, 'legacy-room').group.members[0]?.agent).toBe('antigravity')
  expect(
    readBotGroupReplies(groups, 'legacy-room', undefined, { first: 1, last: 1, throughId: 0 }).group
      .members[0]?.agent
  ).toBe('antigravity')

  const reserved = await reserveGroupTurns(groups, created, undefined, [bot], [bot.id])
  expect(reserved.turns).toHaveLength(1)
  expect(reserved.turns[0]).toMatchObject({
    sessionId: originalSessionId,
    agent: 'antigravity'
  })

  const legacyReserved = await reserveGroupTurns(
    groups,
    store.get('legacy-room'),
    undefined,
    [bot],
    [bot.id]
  )
  expect(legacyReserved.turns[0]).toMatchObject({
    sessionId: legacySessionId,
    agent: 'antigravity'
  })

  const { group: withThread, threadId } = await createBotGroupThread(groups, created.id)
  const thread = withThread.threads?.find((entry) => entry.id === threadId)
  expect(thread?.members[0]?.agent).toBe('codex')
  expect(withThread.members[0]?.agent).toBe('antigravity')
  expect(readBotGroup(groups, created.id).group.members[0]?.agent).toBe('antigravity')
  expect(readBotGroup(groups, created.id, undefined, threadId).group.members[0]?.agent).toBe(
    'codex'
  )
})
