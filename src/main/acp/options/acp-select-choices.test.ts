import { describe, expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpListedModels, acpSelectByCategory } from './acp-select-choices'

const selectOption = (
  id: string,
  category?: string
): Extract<SessionConfigOption, { type: 'select' }> => ({
  id,
  name: id,
  ...(category ? { category } : {}),
  type: 'select',
  currentValue: 'm1',
  options: [{ value: 'm1', name: 'M1' }]
})

const boolOption = (
  id: string,
  category?: string
): Extract<SessionConfigOption, { type: 'boolean' }> => ({
  id,
  name: id,
  ...(category ? { category } : {}),
  type: 'boolean',
  currentValue: false
})

describe('acpSelectByCategory', () => {
  it('skips non-select options that share the target category or model id', () => {
    const model = selectOption('model', 'model')
    expect(acpSelectByCategory([boolOption('fast', 'model'), model], 'model')).toBe(model)

    const idOnly = selectOption('model')
    expect(acpSelectByCategory([boolOption('model'), idOnly], 'model')).toBe(idOnly)
  })
})

describe('acpListedModels grouped options', () => {
  // Mirrors DSH's grouped `configOptions[model]`: values are JSON [provider, model] tuples.
  const groupedModel: Extract<SessionConfigOption, { type: 'select' }> = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: JSON.stringify(['arkcli-agent-plan', 'gpt-6.2-sol']),
    options: [
      {
        group: 'deepseek-account',
        name: 'DeepSeek Account',
        options: [
          { value: JSON.stringify(['deepseek-account', 'deepseek-chat']), name: 'DeepSeek-V4' },
          { value: JSON.stringify(['deepseek-account', 'deepseek-reasoner']), name: 'DeepSeek-R1' }
        ]
      },
      {
        group: 'arkcli-agent-plan',
        name: 'Ark Agent Plan',
        options: [
          { value: JSON.stringify(['arkcli-agent-plan', 'gpt-6.2-sol']), name: 'gpt-6.2-sol' },
          { value: JSON.stringify(['arkcli-agent-plan', 'kimi-k3.1-pro']), name: 'kimi-k3.1-pro' }
        ]
      }
    ]
  }

  it('flattens every group while keeping provider identity and first-seen order', () => {
    const models = acpListedModels(groupedModel, null)
    expect(models.map((model) => model.id)).toEqual([
      JSON.stringify(['deepseek-account', 'deepseek-chat']),
      JSON.stringify(['deepseek-account', 'deepseek-reasoner']),
      JSON.stringify(['arkcli-agent-plan', 'gpt-6.2-sol']),
      JSON.stringify(['arkcli-agent-plan', 'kimi-k3.1-pro'])
    ])
    expect(models.map((model) => model.group)).toEqual([
      { id: 'deepseek-account', label: 'DeepSeek Account' },
      { id: 'deepseek-account', label: 'DeepSeek Account' },
      { id: 'arkcli-agent-plan', label: 'Ark Agent Plan' },
      { id: 'arkcli-agent-plan', label: 'Ark Agent Plan' }
    ])
  })

  it('leaves flat choices ungrouped', () => {
    const models = acpListedModels(selectOption('model', 'model'), null)
    expect(models).toHaveLength(1)
    expect(models[0]?.group).toBeUndefined()
  })

  it('keeps duplicate-name disambiguation qualified by group label', () => {
    const duplicate: Extract<SessionConfigOption, { type: 'select' }> = {
      ...groupedModel,
      options: [
        {
          group: 'provider-a',
          name: 'Provider A',
          options: [{ value: 'a/model', name: 'Same Model' }]
        },
        {
          group: 'provider-b',
          name: 'Provider B',
          options: [{ value: 'b/model', name: 'Same Model' }]
        }
      ]
    }
    const models = acpListedModels(duplicate, null)
    expect(models.map((model) => model.label)).toEqual([
      'Same Model (Provider A)',
      'Same Model (Provider B)'
    ])
  })
})
