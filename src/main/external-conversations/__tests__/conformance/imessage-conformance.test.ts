// iMessage desktop connector conformance suite (design section 5).
import { describe, it, vi } from 'vitest'
import { imessageDriverFactory } from './imessage-driver'
import { KNOWN_GAPS } from './known-gaps'
import { runConformanceScenario } from './runner'
import { CONFORMANCE_SCENARIOS } from './scenarios'

vi.mock('../../../imessage/imessage-switch', () => ({ requireIMessageHost: () => {} }))

describe('Connector conformance: imessage', () => {
  const fallbackPassCache = new Map<string, boolean>()

  for (const scenario of CONFORMANCE_SCENARIOS) {
    it(`[${scenario.id}] ${scenario.title}`, async () => {
      await runConformanceScenario(
        imessageDriverFactory,
        scenario,
        CONFORMANCE_SCENARIOS,
        KNOWN_GAPS,
        fallbackPassCache
      )
    })
  }
})
