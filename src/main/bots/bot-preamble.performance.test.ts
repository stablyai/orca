import { expect, it } from 'vitest'
import { BOT_AGENTS } from '../../shared/bot-types'
import { botNameLine, botRulesBlock, botRulesSections, buildBotPreamble } from './bot-preamble'

function sharedPrefixBytes(left: string, right: string): number {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  const limit = Math.min(a.length, b.length)
  let index = 0
  while (index < limit && a[index] === b[index]) {
    index += 1
  }
  return index
}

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

it('places the entire static Tools and Rules block before per-bot SOUL.md, name and MEMORY.md', () => {
  const cto = buildBotPreamble({
    name: 'CTO',
    agent: 'claude',
    soul: 'You are OldName. Focus on architecture.',
    memory: '- 2026-12-01 initial note'
  })
  const ceo = buildBotPreamble({
    name: 'CEO',
    agent: 'claude',
    soul: 'Focus on strategy.',
    memory: '- 2026-12-02 different note'
  })
  const ctoLater = buildBotPreamble({
    name: 'CTO',
    agent: 'claude',
    soul: 'You are OldName. Focus on architecture.',
    memory: '- 2026-12-01 initial note\n- 2026-12-10 added note'
  })

  const staticBlock = botRulesBlock('claude')
  const crossBotPrefix = sharedPrefixBytes(cto, ceo)
  expect(crossBotPrefix).toBeGreaterThan(Buffer.byteLength(staticBlock, 'utf8'))
  expect(cto.slice(0, crossBotPrefix)).toContain(staticBlock)
  expect(cto.indexOf('## SOUL.md')).toBeLessThan(cto.indexOf(botNameLine('CTO')))
  expect(cto.indexOf(botNameLine('CTO'))).toBeLessThan(cto.indexOf('## MEMORY.md'))

  const sameBotPrefix = sharedPrefixBytes(cto, ctoLater)
  expect(sameBotPrefix).toBeGreaterThan(crossBotPrefix)
  expect(cto.slice(0, sameBotPrefix)).toContain(botNameLine('CTO'))
})
