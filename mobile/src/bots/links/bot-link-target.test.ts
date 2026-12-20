import { expect, it } from 'vitest'
import {
  formatBotAccessRequestDeepLink,
  formatBotDeepLink
} from '../../../../src/shared/bot-deep-link'
import { redirectSystemPath } from '../../../app/+native-intent'
import { parseBotLinkTarget, withBotLinkDestination } from './bot-link-target'

const ITEM_LINK = 'orca://bot/pilot?conversation=slack%3AT1%3AC1%3A1.0&botItem=737'
const NEW_SIDE_LINK = 'orca://bot/pilot?new=side'

it('parses ?new=side and preserves destination modifiers on resolved or picked host openings', () => {
  const sideTarget = parseBotLinkTarget(NEW_SIDE_LINK)
  expect(sideTarget).toEqual({ kind: 'bot', botId: 'pilot', newSideChat: true })
  const itemTarget = parseBotLinkTarget(ITEM_LINK)
  expect(itemTarget).toEqual({ kind: 'bot', botId: 'pilot', botItem: 737 })
  const picked = { computer: 'laptop' }
  expect(withBotLinkDestination(sideTarget!, picked)).toEqual({
    computer: 'laptop',
    newSideChat: true
  })
  expect(withBotLinkDestination(itemTarget!, picked)).toEqual({
    computer: 'laptop',
    botItem: 737
  })
  expect(withBotLinkDestination({ kind: 'bot', botId: 'pilot' }, picked)).toBe(picked)
})

it('keeps orca://bot links out of the route table, which has no /bot route, for usePairingLinks to open', () => {
  const thread = formatBotDeepLink({
    botId: 'pilot',
    conversation: { source: 'slack', externalId: 'T1:C1:1.0:U1' }
  })
  const access = formatBotAccessRequestDeepLink({ token: 'a'.repeat(43) })
  for (const link of [thread, 'orca://bot/pilot', ITEM_LINK, NEW_SIDE_LINK, access]) {
    expect(redirectSystemPath({ path: link })).toBeNull()
  }
  expect(redirectSystemPath({ path: 'orca://slack/link?t=fixture-token' })).toBeNull()
  expect(redirectSystemPath({ path: '/settings' })).toBe('/settings')
  expect(redirectSystemPath({ path: 'orca://pair?code=abc' })).toBe('orca://pair?code=abc')
})
