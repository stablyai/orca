import { expect, it } from 'vitest'
import { grokModelCatalogFromState } from './grok-model-catalog'

it('keeps Grok reasoning choices when their descriptions are null or absent', () => {
  const [custom, plain] = grokModelCatalogFromState({
    currentModelId: 'model-b',
    availableModels: [
      {
        modelId: 'model-b',
        name: 'Custom model',
        _meta: {
          supportsReasoningEffort: true,
          reasoningEffort: 'none',
          reasoningEfforts: [
            { id: 'none', value: 'none', label: 'None', description: null, default: false },
            { id: 'low', value: 'low', label: 'Low' },
            { id: 'high', value: 'high', label: 'High', description: 'More reasoning' },
            { id: 'max', value: 'max', label: 'Max', description: null, default: false }
          ]
        }
      },
      { modelId: 'plain', name: 'Plain model', _meta: { agentType: 'grok-build-plan' } }
    ]
  })

  expect(custom).toMatchObject({
    id: 'model-b',
    efforts: [
      { value: 'none', label: 'None' },
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High', description: 'More reasoning' },
      { value: 'max', label: 'Max' }
    ],
    declaredDefaultEffort: 'none'
  })
  expect(plain).toMatchObject({ id: 'plain', efforts: [] })
})

it('names the model a new Grok session opens on as the listing default', () => {
  const models = grokModelCatalogFromState({
    currentModelId: 'grok-b',
    availableModels: [
      { modelId: 'grok-a', name: 'Grok A' },
      { modelId: 'grok-b', name: 'Grok B' }
    ]
  })

  expect(models.map(({ id, isDefault }) => ({ id, isDefault }))).toEqual([
    { id: 'grok-a', isDefault: false },
    { id: 'grok-b', isDefault: true }
  ])
})
