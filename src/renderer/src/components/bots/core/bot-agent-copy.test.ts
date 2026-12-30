import { expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { botCopyChoices } from './bot-agent-copy'

it('keeps only the saved copy ID on a paired bot until the user chooses the base agent', () => {
  const bot = stampBotHost('runtime:other', makeTestBot({ agent: 'codex' }))
  const copies = [{ id: 'codex.blue', agent: 'codex' as const, name: 'Blue' }]
  expect(botCopyChoices({ ...bot, agentCopy: 'codex.blue' }, copies)).toEqual([
    { id: 'codex.blue', title: 'codex.blue' }
  ])
  expect(botCopyChoices(bot, copies)).toEqual([])
  expect(botCopyChoices({ ...bot, hostId: 'local' }, copies)).toEqual([
    { id: 'codex.blue', title: 'Blue' }
  ])
})
