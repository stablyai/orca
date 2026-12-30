import { expect, it } from 'vitest'
import { botRunsOn } from './start-page-bot'

it('names the bot copy when it has no model and falls back safely after deletion', () => {
  const bot = { hostId: 'local', agent: 'codex', agentCopy: 'codex.blue' } as const
  const copies = [{ id: 'codex.blue', agent: 'codex' as const, name: 'Blue' }]
  expect(botRunsOn(bot, copies, () => 'Codex')).toEqual({ runsOn: 'Blue', usesChatDefault: true })
  expect(botRunsOn(bot, [], () => 'Codex')).toEqual({ runsOn: 'Codex', usesChatDefault: true })
  expect(botRunsOn({ ...bot, launch: { model: 'my-model' } }, copies, () => 'Codex')).toEqual({
    runsOn: 'my-model',
    usesChatDefault: false
  })
})
