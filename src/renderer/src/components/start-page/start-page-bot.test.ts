import { expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { botRunsOn } from './start-page-bot'

it('names the bot copy when it has no model and falls back safely after deletion', () => {
  const bot = makeTestBot({ agent: 'codex', agentCopy: 'codex.blue' })
  const copies = [{ id: 'codex.blue', agent: 'codex' as const, name: 'Blue' }]
  expect(botRunsOn(bot, copies, () => 'Codex')).toEqual({ runsOn: 'Blue', usesChatDefault: true })
  expect(botRunsOn(bot, [], () => 'Codex')).toEqual({ runsOn: 'Codex', usesChatDefault: true })
  expect(botRunsOn(stampBotHost('runtime:other', bot), copies, () => 'Codex').runsOn).toBe('Codex')
  expect(botRunsOn({ ...bot, launch: { model: 'my-model' } }, copies, () => 'Codex')).toEqual({
    runsOn: 'my-model',
    usesChatDefault: false
  })
})
