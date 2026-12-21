import { describe, expect, it } from 'vitest'
import { formatBotDeepLink, parseBotDeepLink } from '../../../shared/bot-deep-link'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-links'
import { openBotDeepLink } from './bot-deep-link-open'

const untouchedStore: ExternalConversationLinkStore = {
  getAllWorktreeMeta: () => {
    throw new Error('store should not be read')
  },
  getWorktreeMeta: () => {
    throw new Error('store should not be read')
  },
  setWorktreeMeta: () => {
    throw new Error('store should not be written')
  },
  getRepos: () => {
    throw new Error('store should not be read')
  }
}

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

describe('a link that starts a new side chat', () => {
  it('round-trips orca://bot/<botId>?new=side and opens a new side chat without touching the store', async () => {
    const link = parseBotDeepLink('orca://bot/bot-1?new=side')
    expect(link).toEqual({ botId: 'bot-1', newSideChat: true })
    expect(formatBotDeepLink(link!)).toBe('orca://bot/bot-1?new=side')
    expect(parseBotDeepLink(formatBotDeepLink(link!))).toEqual(link)
    expect(await openBotDeepLink(untouchedStore, link!)).toEqual({
      kind: 'new-side-chat',
      botId: 'bot-1'
    })
  })

  it('refuses malformed or conflicting new params', () => {
    for (const url of [
      'orca://bot/bot-1?new=home',
      'orca://bot/bot-1?new=',
      'orca://bot/bot-1?new=SIDE',
      'orca://bot/bot-1?new=side&new=home',
      'orca://bot/bot-1?new=home&new=side',
      'orca://bot/bot-1?new=side&new=side',
      'orca://bot/bot-1?new=side&botItem=7',
      'orca://bot/bot-1?new=side&conversation=slack%3AT1%3AC1%3A1.0',
      'orca://bot/bot-1?new=side&session=s1',
      'orca://bot/bot-1?new=side&item=i1'
    ]) {
      expect(parseBotDeepLink(url)).toBeNull()
    }
  })
})
