import { expect, it } from 'vitest'
import { BOT_AGENTS } from '../../shared/bot-types'
import { botRulesBlock, botRulesSections } from './bot-preamble'

// #56222: launched sessions must share the rendered rules for each provider.
it.each([100, 1_000])(
  'shares one frozen rules object per provider across %i sessions',
  (sessions) => {
    const rules = new Set<ReturnType<typeof botRulesSections>>()
    for (let index = 0; index < sessions; index++) {
      const agent = BOT_AGENTS[index % BOT_AGENTS.length]!
      const sections = botRulesSections(agent)
      expect(Object.isFrozen(sections)).toBe(true)
      expect(botRulesBlock(agent)).toBe(sections.block)
      rules.add(sections)
    }

    expect(rules.size).toBe(BOT_AGENTS.length)
  }
)
