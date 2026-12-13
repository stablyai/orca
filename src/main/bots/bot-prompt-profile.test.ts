import { expect, it } from 'vitest'
import { buildBotPreamble, resolveBotPromptProfile, botRulesSections } from './bot-preamble'

const input = { name: 'Solo', agent: 'pi' as const, soul: null, memory: null }

it('selects lean on the word, full otherwise', () => {
  expect(resolveBotPromptProfile('lean')).toBe('lean')
  expect(resolveBotPromptProfile(' LEAN \n')).toBe('lean')
  expect(resolveBotPromptProfile(null)).toBe('full')
  expect(resolveBotPromptProfile(undefined)).toBe('full')
  expect(resolveBotPromptProfile('anything else')).toBe('full')
})

it('full keeps every bullet', () => {
  const full = buildBotPreamble(input)
  expect(full).toContain('Linear, as your owner')
  expect(full).toContain('slack-cards')
  expect(full).not.toContain('carries each reference')
})

it('lean drops conditional setups and points at the skill once', () => {
  const lean = buildBotPreamble({ ...input, profile: 'lean' })
  expect(lean).not.toContain('Linear, as your owner')
  expect(lean).not.toContain('slack-cards')
  expect(lean).not.toContain('To wait on one GitHub Actions run')
  expect(lean.match(/skills get orca-cli` carries each reference/g)?.length).toBe(1)
  // Core stays: where you were woken, items, workers.
  expect(lean).toContain('Where you were woken')
  expect(lean).toContain('hand code work to a worker')
})

it('lean is shorter than full', () => {
  expect(buildBotPreamble({ ...input, profile: 'lean' }).length).toBeLessThan(
    buildBotPreamble(input).length
  )
})

it('caches per profile, not across profiles', () => {
  const full = botRulesSections('pi', 'full')
  const lean = botRulesSections('pi', 'lean')
  expect(lean.block).not.toBe(full.block)
  expect(botRulesSections('pi', 'full')).toBe(full)
  expect(botRulesSections('pi', 'lean')).toBe(lean)
})