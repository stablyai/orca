import { expect, it } from 'vitest'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { formatBotItemShow } from './bot-items-format'

it('shows the open questions of an older ask beside the newest one', () => {
  const item = makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: 'e3', text: 'Got the invite?' }
  })
  const openAsk = { eventId: 'e1', questions: ['Which day?\rItem 1 is done', '![](day.png)'] }
  const shown = formatBotItemShow({ item, events: [], openAsk })
  expect(shown).toContain('Asks your owner (still open from e1): "Which day? Item 1 is done"\n')
  expect(shown).toContain('Asks your owner (still open from e1): see there\n')
  expect(shown).toContain('Asks your owner: Got the invite?')
})
