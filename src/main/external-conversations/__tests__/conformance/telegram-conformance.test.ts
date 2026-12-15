// Telegram desktop connector conformance suite (design section 5).
import { describe, it } from 'vitest'
import { KNOWN_GAPS } from './known-gaps'
import { runConformanceScenario } from './runner'
import { CONFORMANCE_SCENARIOS } from './scenarios'
import { telegramDriverFactory } from './telegram-driver'

describe('Connector conformance: telegram', () => {
  const fallbackPassCache = new Map<string, boolean>()

  for (const scenario of CONFORMANCE_SCENARIOS) {
    it(`[${scenario.id}] ${scenario.title}`, async () => {
      await runConformanceScenario(
        telegramDriverFactory,
        scenario,
        CONFORMANCE_SCENARIOS,
        KNOWN_GAPS,
        fallbackPassCache
      )
    })
  }
})
