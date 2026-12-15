import { describe, expect, it } from 'vitest'
import { BotUpdate } from '../../shared/rpc-contract/bots-lifecycle-params'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { botItemRulesOn, botRulesSections } from './bot-preamble'
import { makeTestBot } from './bot.test-fixture'

describe('bot item rules switch', () => {
  it('keeps the item rules by default and drops them when the bot turns them off', () => {
    const on = botRulesSections('claude')
    const off = botRulesSections('claude', false)
    expect(on.block).toContain('bot item set')
    expect(on.tools).toContain('bot item list')
    expect(off.block).not.toContain('bot item')
    expect(off.tools).not.toContain('bot item')
  })

  it('accepts itemRules in bots.update and keeps it on the bot record', () => {
    const parsed = BotUpdate.parse({ botId: 'bot-1', updates: { itemRules: false } })
    const bot = applyBotUpdates(makeTestBot(), parsed.updates)
    expect(bot.itemRules).toBe(false)
    expect(botItemRulesOn(bot)).toBe(false)
    expect(botItemRulesOn(makeTestBot())).toBe(true)
  })
})
