import { describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from './agent-launch-model-preferences'
import { resolveAgentSessionOptionLaunch } from '../../agent-session/options/launch/agent-session-option-launch'
import { getAgentSessionOptionLaunchCatalog } from '../../agent-session/options/agent-session-option-catalog'
import { resolveAgentLaunchCommand } from '../startup/tui-agent-launch-command'
import { sourceControlActionOptions } from '../../source-control/ai/recipes/source-control-action-options'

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

describe('checkAgentLaunchModelPreferences for OpenCode efforts', () => {
  it('accepts OpenCode variant efforts without leaking static picker options or argv claims', () => {
    for (const effort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'default']) {
      expect(
        checkAgentLaunchModelPreferences({
          agent: 'opencode',
          model: 'openai/gpt-6.3-astra',
          effort,
          openCodeModelLaunchSupported: true
        })
      ).toEqual({ preferences: { model: 'openai/gpt-6.3-astra', effort } })
    }
    expect(
      resolveAgentSessionOptionLaunch(
        'opencode',
        { model: 'openai/gpt-6.3-astra', effort: 'xhigh' },
        [],
        false
      )
    ).toEqual({
      args: ['--model', 'openai/gpt-6.3-astra'],
      appliedValues: { model: 'openai/gpt-6.3-astra' }
    })
    expect(sourceControlActionOptions('opencode', 'openai/gpt-6.3-astra')).toEqual([])
  })

  it('refuses unknown OpenCode efforts and #variant models combined with --effort', () => {
    const unknownEffort = checkAgentLaunchModelPreferences({
      agent: 'opencode',
      model: 'openai/gpt-6.3-astra',
      effort: 'ultra',
      openCodeModelLaunchSupported: true
    })
    expect('refusal' in unknownEffort && unknownEffort.refusal.code).toBe('invalid_argument')

    const duplicateVariant = checkAgentLaunchModelPreferences({
      agent: 'opencode',
      model: 'openai/gpt-6.3-astra#high',
      effort: 'xhigh',
      openCodeModelLaunchSupported: true
    })
    expect('refusal' in duplicateVariant && duplicateVariant.refusal.code).toBe('invalid_argument')
  })
})

describe('checkAgentLaunchModelPreferences for Antigravity discovered efforts', () => {
  it('emits verified xhigh, composes leveled ids, preserves --effort on resume launchConfig, and keeps unverified callers on static fallback', () => {
    const rejected = checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'xhigh'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')
    expect(
      resolveAgentSessionOptionLaunch(
        'antigravity',
        { model: 'gemini-4-neon', effort: 'xhigh' },
        [],
        false
      )
    ).toEqual({
      args: ['--model', 'gemini-4-neon'],
      appliedValues: { model: 'gemini-4-neon' }
    })

    const acceptedEfforts = ['low', 'medium', 'high', 'xhigh']
    expect(
      checkAgentLaunchModelPreferences({
        agent: 'antigravity',
        model: 'gemini-4-neon',
        effort: 'xhigh',
        acceptedEfforts
      })
    ).toEqual({ preferences: { model: 'gemini-4-neon', effort: 'xhigh' } })

    const base = resolveAgentLaunchCommand({
      agent: 'antigravity',
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' },
      sessionOptionsOverrideAgentArgs: true,
      acceptedEfforts
    })
    expect(base).toMatchObject({
      ok: true,
      command: "agy '--model' 'gemini-4-neon' '--effort' 'xhigh'",
      resumeLaunch: {
        agentCommand: "agy '--model' 'gemini-4-neon' '--effort' 'xhigh'",
        agentArgs: "'--model' 'gemini-4-neon' '--effort' 'xhigh'"
      },
      appliedSessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
    })

    const releveled = resolveAgentLaunchCommand({
      agent: 'antigravity',
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      sessionOptions: { model: 'gemini-4-neon-low', effort: 'xhigh' },
      sessionOptionsOverrideAgentArgs: true,
      acceptedEfforts
    })
    expect(releveled).toMatchObject({
      ok: true,
      command: "agy '--model' 'gemini-4-neon' '--effort' 'xhigh'",
      resumeLaunch: { agentCommand: "agy '--model' 'gemini-4-neon' '--effort' 'xhigh'" }
    })
  })

  it('defers known discovered efforts when opted in while refusing bogus spellings', () => {
    for (const effort of ['none', 'minimal', 'xhigh', 'max']) {
      expect(
        checkAgentLaunchModelPreferences({
          agent: 'antigravity',
          model: 'gemini-4-neon',
          effort,
          deferAntigravityDiscoveredEffort: true
        })
      ).toEqual({ preferences: { model: 'gemini-4-neon', effort } })
    }

    const bogus = checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'turbo',
      deferAntigravityDiscoveredEffort: true
    })
    expect('refusal' in bogus && bogus.refusal.code).toBe('invalid_argument')

    const missingModel = checkAgentLaunchModelPreferences({
      agent: 'antigravity',
      effort: 'xhigh',
      deferAntigravityDiscoveredEffort: true
    })
    expect('refusal' in missingModel && missingModel.refusal).toEqual({
      code: 'invalid_argument',
      message: '--effort requires --model.'
    })
  })
})
