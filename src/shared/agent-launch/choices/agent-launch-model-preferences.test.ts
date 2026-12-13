import { describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from './agent-launch-model-preferences'
import { resolveAgentSessionOptionLaunch } from '../../agent-session/options/launch/agent-session-option-launch'

// Codex advertises these for gpt-6.3-astra; Orca's seed lists no such model, so its ladder is the whole vocabulary.
const ADVERTISED_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

describe('checkAgentLaunchModelPreferences for the Codex effort ladder', () => {
  it('accepts every advertised effort for an unlisted model and passes it through unchanged', () => {
    for (const effort of ADVERTISED_EFFORTS) {
      expect(
        checkAgentLaunchModelPreferences({ agent: 'codex', model: 'gpt-6.3-astra', effort })
      ).toEqual({ preferences: { model: 'gpt-6.3-astra', effort } })
    }
    expect(
      resolveAgentSessionOptionLaunch(
        'codex',
        { model: 'gpt-6.3-astra', effort: 'persistent' },
        [],
        false
      )
    ).toMatchObject({
      args: ['-m', 'gpt-6.3-astra', '-c', 'model_reasoning_effort=persistent'],
      appliedValues: { model: 'gpt-6.3-astra', effort: 'persistent' }
    })
  })

  it('still refuses an effort name Codex never advertises', () => {
    const rejected = checkAgentLaunchModelPreferences({
      agent: 'codex',
      model: 'gpt-6.3-astra',
      effort: 'turbo'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
  })

  it('keeps each seeded model at its own ceiling', () => {
    const accepted = checkAgentLaunchModelPreferences({
      agent: 'codex',
      model: 'gpt-5.6-luna',
      effort: 'max'
    })
    expect(accepted).toEqual({ preferences: { model: 'gpt-5.6-luna', effort: 'max' } })

    for (const effort of ['ultra', 'persistent']) {
      const rejected = checkAgentLaunchModelPreferences({
        agent: 'codex',
        model: 'gpt-5.6-luna',
        effort
      })
      expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
    }
  })
})

describe('checkAgentLaunchModelPreferences for Grok', () => {
  it('accepts max for a custom model and keeps the seeded models below it', () => {
    expect(
      checkAgentLaunchModelPreferences({ agent: 'grok', model: 'deepseek-flash', effort: 'max' })
    ).toEqual({ preferences: { model: 'deepseek-flash', effort: 'max' } })

    const rejected = checkAgentLaunchModelPreferences({
      agent: 'grok',
      model: 'grok-4.7',
      effort: 'max'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
  })
})
