import { describe, expect, it } from 'vitest'
import { formatBotDeepLink, parseBotDeepLink } from '../../../shared/bot-deep-link'
import { openBotDeepLink } from './bot-deep-link-open'

// What the cloud's entry page hands Orca for an agent's link to its tracked work: the thread an
// older Orca falls back to, and the item.
const ITEM_LINK = 'orca://bot/bot-1?conversation=slack%3AT1%3AC1%3A1.0&botItem=737'

describe("an agent's link to its tracked work", () => {
  it('opens that item, never the thread it was posted in', async () => {
    const link = parseBotDeepLink(ITEM_LINK)
    expect(link).toEqual({
      botId: 'bot-1',
      conversation: { source: 'slack', externalId: 'T1:C1:1.0' },
      botItem: 737
    })
    // No store read: the renderer finds the bot and its item on whichever computer lists it.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an item link returns before any store read.
    expect(await openBotDeepLink(null as never, link!)).toEqual({
      kind: 'bot-item',
      botId: 'bot-1',
      botItem: 737
    })
    expect(parseBotDeepLink(formatBotDeepLink(link!))).toEqual(link)
  })

  it('refuses a malformed item number', () => {
    for (const botItem of ['0', '-1', '7.5', 'x', '12345678901']) {
      expect(parseBotDeepLink(`orca://bot/bot-1?botItem=${botItem}`)).toBeNull()
    }
  })
})
