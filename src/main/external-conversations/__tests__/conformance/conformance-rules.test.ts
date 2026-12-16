// Verifies section 5.2 enforcement rules and global catalog integrity across all desktop adapters.
import { describe, expect, it } from 'vitest'
import { DESKTOP_CAPABILITIES } from './capabilities'
import type { AdapterObservation, ConformanceDriverFactory, ConformanceScenario } from './contract'
import { KNOWN_GAPS } from './known-gaps'
import { runConformanceScenario, validateConformanceCatalog } from './runner'
import { CONFORMANCE_SCENARIOS } from './scenarios'
import { telegramDriverFactory } from './telegram-driver'

function emptyObservation(overrides: Partial<AdapterObservation> = {}): AdapterObservation {
  return {
    seamMessages: [],
    seamAnswers: [],
    seamCancels: [],
    outboundAnswers: [],
    outboundFiles: [],
    longAnswerPayloads: [],
    notices: [],
    ackAddedCount: 0,
    ackRemovedCount: 0,
    status: { appeared: false, updates: [], cleared: false, orphansAfterRestart: 0 },
    promptCards: new Map(),
    typedPromptCodes: new Map(),
    textsBeforeDownloadRelease: new Map(),
    slowDownloadStarted: new Map(),
    health: 'connected',
    ...overrides
  }
}

function syntheticFactory(
  adapter: 'lark' | 'telegram' | 'imessage',
  observation: AdapterObservation
): ConformanceDriverFactory {
  return {
    adapter,
    capabilities: DESKTOP_CAPABILITIES[adapter],
    async create() {
      return {
        adapter,
        capabilities: DESKTOP_CAPABILITIES[adapter],
        async runStep() {},
        async observe() {
          return observation
        },
        async cleanup() {}
      }
    }
  }
}

describe('Connector conformance catalog and enforcement rules (section 5.2)', () => {
  it('validates the live catalog and known-gaps metadata across all desktop adapters', () => {
    expect(() =>
      validateConformanceCatalog(DESKTOP_CAPABILITIES, CONFORMANCE_SCENARIOS, KNOWN_GAPS)
    ).not.toThrow()
  })

  it('fails an unlisted failing scenario', async () => {
    const scenario: ConformanceScenario = {
      id: 'synthetic.must-answer',
      group: 'admission',
      title: 'must answer',
      steps: [],
      expect: [{ kind: 'outbound_answer_count', count: 1 }]
    }
    await expect(
      runConformanceScenario(syntheticFactory('lark', emptyObservation()), scenario, [scenario], [])
    ).rejects.toThrow(/not capability-skipped and not in known-gaps\.ts/)
  })

  it('fails a known-gap entry whose scenario now passes ("remove me")', async () => {
    const scenario: ConformanceScenario = {
      id: 'synthetic.now-fixed',
      group: 'admission',
      title: 'now fixed',
      steps: [],
      expect: [{ kind: 'outbound_answer_count', count: 1 }]
    }
    await expect(
      runConformanceScenario(
        syntheticFactory('lark', emptyObservation({ outboundAnswers: ['Fixed!'] })),
        scenario,
        [scenario],
        [{ adapter: 'lark', scenario: scenario.id, issue: 'item 1235', summary: 'stale gap' }]
      )
    ).rejects.toThrow(/remove me/)
  })

  it('requires a capability-skipped scenario to pass its declared fallback', async () => {
    const primary: ConformanceScenario = {
      id: 'synthetic.needs-buttons',
      group: 'prompts',
      title: 'needs buttons',
      needs: ['buttons'],
      fallback: 'synthetic.typed-fallback',
      steps: [],
      expect: [{ kind: 'outbound_answer_count', count: 1 }]
    }
    const fallback: ConformanceScenario = {
      id: 'synthetic.typed-fallback',
      group: 'prompts',
      title: 'typed fallback',
      needs: ['no-buttons'],
      steps: [],
      expect: [{ kind: 'prompt_typed_code_offered', promptId: 'p1' }]
    }
    await expect(
      runConformanceScenario(
        syntheticFactory('imessage', emptyObservation()),
        primary,
        [primary, fallback],
        []
      )
    ).rejects.toThrow(/fallback "synthetic\.typed-fallback" must pass/)

    const passingFallback = syntheticFactory(
      'imessage',
      emptyObservation({ typedPromptCodes: new Map([['p1', 'ABC123']]) })
    )
    const outcome = await runConformanceScenario(passingFallback, primary, [primary, fallback], [])
    expect(outcome.outcome).toBe('capability_skip')
  })

  it('rejects a known-gap entry that targets a capability-skipped scenario', async () => {
    const primary: ConformanceScenario = {
      id: 'synthetic.needs-buttons',
      group: 'prompts',
      title: 'needs buttons',
      needs: ['buttons'],
      fallback: 'synthetic.typed-fallback',
      steps: [],
      expect: []
    }
    await expect(
      runConformanceScenario(
        syntheticFactory('imessage', emptyObservation()),
        primary,
        [primary],
        [
          {
            adapter: 'imessage',
            scenario: primary.id,
            issue: 'item 1235',
            summary: 'wrongly listed'
          }
        ]
      )
    ).rejects.toThrow(/already capability-skipped/)
  })

  it('observes real command_reply notices on a connector command so command gaps flip to "remove me"', async () => {
    const startCommand: ConformanceScenario = {
      id: 'synthetic.telegram-start',
      group: 'commands',
      title: '/start replies without starting a turn',
      steps: [
        {
          kind: 'inbound_message',
          id: 'm1',
          actor: 'owner',
          place: { kind: 'dm', actor: 'owner' },
          text: '/start'
        }
      ],
      expect: [
        { kind: 'seam_message_count', count: 0 },
        { kind: 'outbound_notice', noticeKind: 'command_reply', count: 1 }
      ]
    }
    const result = await runConformanceScenario(
      telegramDriverFactory,
      startCommand,
      [startCommand],
      []
    )
    expect(result.outcome).toBe('passed')
  })
})
