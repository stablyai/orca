import { describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from './agent-launch-model-preferences'
import { resolveAgentSessionOptionLaunch } from '../../agent-session/options/launch/agent-session-option-launch'
import { getAgentSessionOptionLaunchCatalog } from '../../agent-session/options/agent-session-option-catalog'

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

describe('checkAgentLaunchModelPreferences for a configured Codex provider', () => {
  it('launches a listed pick on its own provider and refuses an id the shell stripped', () => {
    const model = 'codex-provider:["azure","gpt-deployment"]'
    expect(checkAgentLaunchModelPreferences({ agent: 'codex', model, effort: 'high' })).toEqual({
      preferences: { model, effort: 'high' }
    })
    expect(
      resolveAgentSessionOptionLaunch('codex', { model, effort: 'high' }, [], false)
    ).toMatchObject({
      args: [
        '-m',
        'gpt-deployment',
        '-c',
        'model_provider=azure',
        '-c',
        'model_reasoning_effort=high'
      ],
      appliedValues: { model, effort: 'high' }
    })

    const stripped = checkAgentLaunchModelPreferences({
      agent: 'codex',
      model: 'codex-provider:[azure,gpt-deployment]'
    })
    expect('refusal' in stripped && stripped.refusal.code).toBe('invalid_argument')
  })
})

describe('checkAgentLaunchModelPreferences for the Grok effort ladder', () => {
  it('accepts max for a BYOK model Orca does not seed and launches it unchanged', () => {
    expect(
      checkAgentLaunchModelPreferences({ agent: 'grok', model: 'deepseek-flash', effort: 'max' })
    ).toEqual({ preferences: { model: 'deepseek-flash', effort: 'max' } })
    expect(
      resolveAgentSessionOptionLaunch('grok', { model: 'deepseek-flash', effort: 'max' }, [], false)
    ).toMatchObject({
      args: ['-m', 'deepseek-flash', '--reasoning-effort', 'max'],
      appliedValues: { model: 'deepseek-flash', effort: 'max' }
    })
  })

  it('keeps max off the picker menu for models Orca does not seed', () => {
    const effort = getAgentSessionOptionLaunchCatalog('grok')?.unknownModelOptions?.find(
      (option) => option.id === 'effort'
    )
    expect(
      effort?.kind.type === 'select' && effort.kind.choices.map((choice) => choice.value)
    ).toEqual(['low', 'medium', 'high', 'xhigh'])
  })

  it('keeps seeded models at their own ceilings', () => {
    for (const [model, effort] of [
      ['grok-4.7', 'max'],
      ['grok-4.5', 'xhigh']
    ]) {
      const rejected = checkAgentLaunchModelPreferences({ agent: 'grok', model, effort })
      expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
    }
  })
})
