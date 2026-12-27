import { expect, it } from 'vitest'
import type { BotItemEvent } from '#shared/bots/items/bot-items'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { formatBotItemShow } from './bot-items-format'

it('shows the open questions of an older ask beside the newest one', () => {
  const event = (id: string, kind: 'bot' | 'owner', data: Record<string, unknown>) =>
    ({ id, kind: 'commented', actor: { kind }, data, at: 0 }) as BotItemEvent
  const questions = ['Which banner?', 'Which day?'].map((prompt) => ({ prompt, options: [] }))
  const item = makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: 'e3', text: 'Got the invite?', at: 0 },
    waitingAsk: 'e1'
  })
  const events = [
    event('e1', 'bot', { ask: { questions } }),
    event('e2', 'owner', { text: 'Which banner? \u2192 Blue' }),
    event('e3', 'bot', { text: 'Got the invite?' })
  ]
  const shown = formatBotItemShow({ item, events })
  expect(shown).toContain('Asks your owner (still open from e1): Which day?')
  expect(shown).not.toContain('(still open from e1): Which banner?')
  expect(shown).toContain('Asks your owner: Got the invite?')
  expect(formatBotItemShow({ item, events: [] })).toContain('(still open from e1): see there')
})
