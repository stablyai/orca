import { describe, expect, it } from 'vitest'
import { listedModels } from './claude-structured-model-catalog'

describe('listedModels labels', () => {
  it('names aliases and full model ids alike, without the Claude vendor', () => {
    const models = listedModels({
      models: [
        {
          value: 'default',
          displayName: 'Default (recommended)',
          resolvedModel: 'claude-sonnet-5'
        },
        { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' },
        {
          value: 'claude-fable-5-2',
          displayName: 'Claude Fable 5.2',
          resolvedModel: 'claude-fable-5-2'
        },
        { value: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' },
        { value: 'claude-opus-4-8', displayName: 'Claude Opus 4.8' },
        { value: 'claude-3-5-sonnet-20241022', displayName: 'Claude 3.5 Sonnet' },
        { value: 'my-gateway-model' },
        { value: 'custom-route', displayName: 'Claude via Gateway' },
        { value: 'gateway/team[1m]', displayName: 'Team Model', resolvedModel: 'gateway/team' },
        { value: 'team[200k]', displayName: 'Team (200K context)', resolvedModel: 'team' }
      ]
    })
    expect(models.map((model) => [model.id, model.label])).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-fable-5-2', 'Fable 5.2'],
      ['claude-sonnet-5', 'Sonnet 5'],
      ['claude-opus-4-8', 'Opus 4.8'],
      ['claude-3-5-sonnet-20241022', 'Claude 3.5 Sonnet'],
      ['my-gateway-model', 'my-gateway-model'],
      ['custom-route', 'Claude via Gateway'],
      ['gateway/team', 'Team Model'],
      ['team', 'Team'],
      ['opus', 'Opus'],
      ['gateway/team[1m]', 'Team Model (1M context)'],
      ['team[200k]', 'Team (200K context)']
    ])
  })

  it("names an alias from its own id when the CLI gives it a listed row's name", () => {
    const models = listedModels({
      models: [
        { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
        { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5' }
      ]
    })
    expect(models.map((model) => [model.id, model.label])).toEqual([
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-opus-5', 'Opus 5'],
      ['opus', 'Opus']
    ])
  })

  it('disambiguates further when the alias fallback label is also taken by another listed row', () => {
    const models = listedModels({
      models: [
        { value: 'custom-opus', displayName: 'Opus' },
        { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
        { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5' }
      ]
    })
    expect(models.map((model) => [model.id, model.label])).toEqual([
      ['custom-opus', 'Opus'],
      ['claude-opus-5-5', 'Opus 5.5'],
      ['claude-opus-5', 'Opus 5'],
      ['opus', 'Opus (opus)']
    ])
  })
})
