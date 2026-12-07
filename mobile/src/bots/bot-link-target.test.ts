import { expect, it } from 'vitest'
import {
  formatBotAccessRequestDeepLink,
  formatBotDeepLink
} from '../../../src/shared/bot-deep-link'
import { redirectSystemPath } from '../../app/+native-intent'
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

it('keeps orca://bot links out of the route table, which has no /bot route, for usePairingLinks to open', () => {
  const thread = formatBotDeepLink({
    botId: 'pilot',
    conversation: { source: 'slack', externalId: 'T1:C1:1.0:U1' }
  })
  const access = formatBotAccessRequestDeepLink({ token: 'a'.repeat(43) })
  for (const link of [thread, 'orca://bot/pilot', ITEM_LINK, access]) {
    expect(redirectSystemPath({ path: link })).toBeNull()
  }
  expect(redirectSystemPath({ path: 'orca://slack/link?t=fixture-token' })).toBeNull()
  expect(redirectSystemPath({ path: '/settings' })).toBe('/settings')
  expect(redirectSystemPath({ path: 'orca://pair?code=abc' })).toBe('orca://pair?code=abc')
})
