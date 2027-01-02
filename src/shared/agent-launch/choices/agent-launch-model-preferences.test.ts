import { describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from './agent-launch-model-preferences'

describe('checkAgentLaunchModelPreferences for Codex effort none', () => {
  it('accepts effort none for custom provider and unlisted Codex models', () => {
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'codex',
        model: 'codex-provider:local/my-model',
        effort: 'none'
      })
    ).toEqual({
      preferences: { model: 'codex-provider:local/my-model', effort: 'none' }
    })

    expect(
      checkAgentLaunchModelPreferences({
        agent: 'codex',
        model: 'gpt-6-astra',
        effort: 'none'
      })
    ).toEqual({
      preferences: { model: 'gpt-6-astra', effort: 'none' }
    })
  })

  it('still rejects unknown effort values for unlisted Codex models', () => {
    const result = checkAgentLaunchModelPreferences({
      agent: 'codex',
      model: 'codex-provider:local/my-model',
      effort: 'turbo'
    })
    expect('refusal' in result).toBe(true)
    if ('refusal' in result) {
      expect(result.refusal.code).toBe('invalid_argument')
    }
  })
})
