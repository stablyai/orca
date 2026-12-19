import { describe, expect, it } from 'vitest'
import { readClaudeCatalogObservation } from './claude-model-catalog-observation'
import { readClaudeSettingsApplied } from '../structured/launch/claude-structured-session-options'
import { configuredCatalogChoice } from '../../native-chat/agent-model-catalog/agent-model-catalog-configured-row'
import { agentModelCatalogEntryWithSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'

describe('claude [1m] window suffix preservation', () => {
  it('keeps the configured [1m] suffix in observation, synthesized catalog row, and entry defaults', () => {
    const replies = new Map<string, unknown>([
      [
        'orca-model-discovery',
        {
          models: [
            {
              value: 'default',
              displayName: 'Default (recommended)',
              resolvedModel: 'claude-opus-5-5'
            },
            {
              value: 'claude-opus-5-5',
              displayName: 'Claude Opus 5.5',
              resolvedModel: 'claude-opus-5-5',
              supportsEffort: true,
              supportedEffortLevels: ['low', 'medium', 'high'],
              supportsFastMode: true,
              supportsAutoMode: false
            },
            { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' }
          ]
        }
      ],
      [
        'orca-model-settings',
        {
          effective: { model: 'opus[1m]' },
          applied: { model: 'claude-opus-5-5', effort: 'medium' }
        }
      ],
      ['orca-signin-discovery', { account: { email: 'test@example.com' } }]
    ])

    const observation = readClaudeCatalogObservation(replies, {}, 'system')
    expect(observation.configured).toEqual({ model: 'claude-opus-5-5[1m]', effort: 'medium' })

    const entry = agentModelCatalogEntryWithSuccess(
      undefined,
      { agent: 'claude', fingerprint: 'claude-test' },
      observation,
      'discovery',
      100
    )
    expect(entry?.configured).toEqual({ modelId: 'claude-opus-5-5[1m]', effort: 'medium', at: 100 })
    expect(entry?.configured?.sameModelIds).toBeUndefined()

    const windowRow = entry?.models.find((row) => row.id === 'claude-opus-5-5[1m]')
    expect(windowRow).toMatchObject({
      id: 'claude-opus-5-5[1m]',
      label: 'Opus 5.5 (1M context)',
      isDefault: true,
      declaredDefaultEffort: 'medium',
      supportsFastMode: true,
      supportsAutoMode: false
    })
    expect(windowRow?.efforts.map((effort) => effort.value)).toEqual(['low', 'medium', 'high'])
    expect(entry?.models.find((row) => row.id === 'claude-opus-5-5')?.isDefault).toBe(false)
  })

  it('does not attach [1m] when ANTHROPIC_MODEL or explicitModel overrides settings.json', () => {
    const settings = {
      effective: { model: 'opus[1m]' },
      applied: { model: 'claude-opus-5-5' }
    }
    expect(readClaudeSettingsApplied(settings, { env: { ANTHROPIC_MODEL: 'opus' } })).toEqual({
      model: 'claude-opus-5-5'
    })
    expect(
      readClaudeSettingsApplied(
        {
          effective: { model: 'opus[1m]', env: { ANTHROPIC_MODEL: 'claude-opus-5-5' } },
          applied: { model: 'claude-opus-5-5' }
        },
        {}
      )
    ).toEqual({ model: 'claude-opus-5-5' })
    expect(readClaudeSettingsApplied(settings, { explicitModel: 'claude-opus-5-5' })).toEqual({
      model: 'claude-opus-5-5'
    })
  })

  it('preserves [1m] for matching full ids and drops it on cross-family mismatches', () => {
    expect(
      readClaudeSettingsApplied({
        effective: { model: 'claude-opus-5-5[1m]' },
        applied: { model: 'claude-opus-5-5' }
      })
    ).toEqual({ model: 'claude-opus-5-5[1m]' })
    expect(
      readClaudeSettingsApplied({
        effective: { model: 'opus[1m]' },
        applied: { model: 'claude-sonnet-5-5' }
      })
    ).toEqual({ model: 'claude-sonnet-5-5' })
  })

  it('does not downgrade a window-suffixed configured row to its windowless resolvedModel', () => {
    expect(
      configuredCatalogChoice(
        [
          {
            id: 'claude-opus-5-5[1m]',
            label: 'Opus 5.5 (1M context)',
            isDefault: false,
            efforts: [],
            resolvedModel: 'claude-opus-5-5'
          },
          {
            id: 'claude-opus-5-5',
            label: 'Opus 5.5',
            isDefault: true,
            efforts: [],
            resolvedModel: 'claude-opus-5-5'
          },
          {
            id: 'opus',
            label: 'Opus',
            isDefault: false,
            efforts: [],
            resolvedModel: 'claude-opus-5-5'
          }
        ],
        'claude-opus-5-5[1m]'
      )
    ).toEqual({ modelId: 'claude-opus-5-5[1m]' })
  })
})
