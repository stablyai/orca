// @vitest-environment happy-dom
// A fresh host read decodes every item anew; the row skips a re-render only when nothing it reads
// changed, and the open ask a withdraw names is one of those things.
import { expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { sameBotItemForRow } from './BotItemRow'

it('treats a changed open ask as a changed row, and an equal fresh read as the same', () => {
  const asked = makeTestBotItem(7, { status: 'needs_you', openAsk: 'e41' })
  const now = 1_700_000_000_000
  expect(sameBotItemForRow(asked, { ...asked }, now)).toBe(true)
  expect(sameBotItemForRow(asked, { ...asked, openAsk: 'e52' }, now)).toBe(false)
  const { openAsk: _gone, ...withdrawn } = asked
  expect(sameBotItemForRow(asked, withdrawn, now)).toBe(false)
})
