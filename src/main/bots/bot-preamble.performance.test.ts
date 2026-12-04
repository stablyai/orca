import { expect, it } from 'vitest'
import { botRulesSections } from './bot-preamble'

// #56222: launched sessions must share the rendered rules for each provider.
it.each([100, 1_000])('shares two rendered rules objects across %i sessions', (sessions) => {
  const rules = Array.from({ length: sessions }, (_, index) =>
    botRulesSections(index % 2 === 0 ? 'claude' : 'codex')
  )

  expect(new Set(rules).size).toBe(2)
})
