import { describe, expect, it } from 'vitest'
import { makeTestBot } from './bot.test-fixture'
import { botChatLaunchDefaults } from './bot-start-options'

describe('botChatLaunchDefaults', () => {
  it('drops launch options the agent does not register, as creating a chat does', () => {
    const bot = makeTestBot({
      agent: 'claude',
      launch: { model: 'claude-sonnet', options: { serviceTier: 'priority' } }
    })

    // serviceTier is a Codex-only key: the create path drops it, so the stored chat holds only the model.
    expect(botChatLaunchDefaults(() => undefined, bot)).toEqual({ model: 'claude-sonnet' })
  })

  it('keeps the agent default selection under the bot own options', () => {
    const bot = makeTestBot({ agent: 'claude', launch: { options: { effort: 'high' } } })
    const settings = {
      nativeChatPermissionMode: 'ask' as const,
      agentLaunchChoices: { claude: { model: 'claude-sonnet' } }
    }

    expect(botChatLaunchDefaults(() => settings, bot)).toEqual({
      model: 'claude-sonnet',
      effort: 'high'
    })
  })
})
