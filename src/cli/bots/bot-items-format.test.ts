import { expect, it } from 'vitest'
import type { BotItemEvent } from '#shared/bots/items/bot-items'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { formatBotItemShow } from './bot-items-format'

it('shows the open questions of an older ask beside the newest one', () => {
  const event = (
    id: string,
    actor: BotItemEvent['actor'],
    data: BotItemEvent['data']
  ): BotItemEvent => ({ id, kind: 'commented', actor, data, at: 0 })
  const bot = { kind: 'bot' as const, botId: 'bot', chatId: 'home' }
  const questions = ['Which banner?', 'Which day?'].map((prompt) => ({ prompt, options: [] }))
  const item = makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: 'e3', text: 'Got the invite?' },
    waitingAsk: 'e1'
  })
  const events = [
    event('e1', bot, { ask: { questions } }),
    event('e2', { kind: 'owner' }, { text: 'Which banner? \u2192 Blue' }),
    event('e3', bot, { text: 'Got the invite?' })
  ]
  const shown = formatBotItemShow({ item, events })
  expect(shown).toContain('Asks your owner (still open from e1): Which day?')
  expect(shown).not.toContain('(still open from e1): Which banner?')
  expect(shown).toContain('Asks your owner: Got the invite?')
  expect(formatBotItemShow({ item, events: [] })).toContain('(still open from e1): see there')
})
