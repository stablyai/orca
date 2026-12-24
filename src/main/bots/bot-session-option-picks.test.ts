import { expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { makeTestBot } from './bot.test-fixture'
import { keepSessionPicksOnBot } from './bot-session-option-picks'

const HOME = '018f0000-0000-7000-8000-000000000001'
const HOME_AFTER_CLEAR = '018f0000-0000-7000-8000-000000000002'
const SIDE_CHAT = '018f0000-0000-7000-8000-000000000003'

it("saves a Home Chat pick as the bot's default, but not a side chat pick", async () => {
  let bot: Bot = makeTestBot({
    agent: 'codex',
    launch: { model: 'gpt-5.5', options: { effort: 'medium' } },
    folderWorkspaceId: 'bot-home',
    chatSessionId: HOME
  })
  const bots: Parameters<typeof keepSessionPicksOnBot>[0] = {
    enabled: () => true,
    list: () => [bot],
    update: async (_id, edit) => {
      const updates = typeof edit === 'function' ? edit(bot) : edit
      bot = { ...bot, launch: updates?.launch ?? undefined }
      return bot
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these two store reads are used.
  const host = {
    deps: {
      store: {
        getConversation: () => ({ location: { workspaceId: folderWorkspaceKey('bot-home') } }),
        latestClearedFrom: (id: string) => (id === HOME_AFTER_CLEAR ? HOME : null)
      }
    }
  } as unknown as StructuredAgentSessionHost
  const pickHighEffort = (sessionId: string) =>
    keepSessionPicksOnBot(
      bots,
      {
        type: 'apply-picks',
        agent: 'codex',
        sessionId,
        picks: [{ modelId: 'gpt-5.5', optionId: 'effort', value: 'high' }]
      },
      host
    )

  expect(await pickHighEffort(SIDE_CHAT)).toBe(true)
  expect(bot.launch).toEqual({ model: 'gpt-5.5', options: { effort: 'medium' } })

  await pickHighEffort(HOME_AFTER_CLEAR)
  expect(bot.launch).toEqual({ model: 'gpt-5.5', options: { effort: 'high' } })
})
