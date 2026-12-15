// Feishu/Lark desktop connector conformance suite (design section 5).
import { describe, it } from 'vitest'
import { KNOWN_GAPS } from './known-gaps'
import { larkDriverFactory } from './lark-driver'
import { runConformanceScenario } from './runner'
import { CONFORMANCE_SCENARIOS } from './scenarios'

describe('Connector conformance: lark', () => {
  const fallbackPassCache = new Map<string, boolean>()

  for (const scenario of CONFORMANCE_SCENARIOS) {
    it(`[${scenario.id}] ${scenario.title}`, async () => {
      await runConformanceScenario(
        larkDriverFactory,
        scenario,
        CONFORMANCE_SCENARIOS,
        KNOWN_GAPS,
        fallbackPassCache
      )
    })
  }
})
