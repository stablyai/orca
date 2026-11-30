import { expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { markImmutableBotSnapshot } from '../../shared/bots/bot-lookup-index'
import { botConversations } from './bot-conversations'

it.each([100, 1000])(
  'reuses the bot lookup across preparation and delivery for a roster of %i',
  async (count) => {
    let idReads = 0
    let roster = markImmutableBotSnapshot(
      Array.from({ length: count }, (_, index): Bot => {
        const id = `bot-${index}`
        return {
          get id() {
            idReads += 1
            return id
          },
          name: id,
          hostId: 'local',
          folder: id,
          folderWorkspaceId: id,
          agent: 'claude',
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
      })
    )
    const conversations = botConversations({
      bots: { enabled: () => true, list: () => roster },
      ensureChat: async () => 'chat',
      startSession: async () => 'session',
      botWork: { pullRequests: async () => [] }
    })
    const botId = `bot-${count - 1}`
    for (let delivery = 0; delivery < count; delivery += 1) {
      expect(conversations.agent?.(botId)).toBe('claude')
      expect(conversations.refusal(botId)).toBeNull()
      expect(conversations.refusal(botId)).toBeNull()
      expect(await conversations.open({ kind: 'bot-chat', botId })).toMatchObject({
        sessionId: 'chat',
        agent: 'claude'
      })
    }
    expect(idReads).toBeLessThanOrEqual(3 * count)

    roster = markImmutableBotSnapshot([
      ...roster.slice(0, -1),
      { ...roster.at(-1)!, paused: true, agent: 'codex' }
    ])
    expect(conversations.refusal(botId)).toBe('bot_paused')
    expect(conversations.agent?.(botId)).toBe('codex')
  }
)
