import { expect, it } from 'vitest'
import { linkedItemBot, parseBotLinkTarget, withLinkedItem } from './bot-link-target'

const ITEM_LINK = 'orca://bot/pilot?conversation=slack%3AT1%3AC1%3A1.0&botItem=737'

it('keeps the linked item on whichever computer opens it, the picked one too', () => {
  const target = parseBotLinkTarget(ITEM_LINK)
  expect(target).toEqual({ kind: 'bot', botId: 'pilot', botItem: 737 })
  const picked = { computer: 'laptop' }
  expect(withLinkedItem(target!, picked)).toEqual({ computer: 'laptop', botItem: 737 })
  expect(withLinkedItem({ kind: 'bot', botId: 'pilot' }, picked)).toBe(picked)
})

it("opens an item another agent owns on that agent's page", () => {
  const pilot = { id: 'pilot' }
  const scout = { id: 'scout' }
  expect(linkedItemBot(pilot, 'scout', [pilot, scout])).toBe(scout)
  expect(linkedItemBot(pilot, 'pilot', [pilot, scout])).toBe(pilot)
  expect(linkedItemBot(pilot, 'gone', [pilot])).toBe(pilot)
})
