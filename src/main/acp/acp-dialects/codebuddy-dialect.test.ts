import { expect, it } from 'vitest'
import { CODEBUDDY_ACP_DIALECT } from './codebuddy-dialect'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { savedEffectiveEffort } from '../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-effort'

it('reads CodeBuddy’s partial ACP levels without replacing a live menu or retiring a saved pick', () => {
  const session = new AcpStructuredOptions(CODEBUDDY_ACP_DIALECT)
  const high = { value: 'high', name: 'High' }
  const enabled = { value: 'enabled', name: 'On (default)' }
  session.adoptSession({
    models: {
      currentModelId: 'glm-5.3',
      availableModels: [
        { modelId: 'glm-5.3', name: 'GLM', _meta: { effortOptions: [high] } },
        { modelId: 'hy4std', name: 'HY', _meta: { effortOptions: [high] } }
      ]
    },
    configOptions: [
      {
        type: 'select',
        id: 'thought_level',
        category: 'thought_level',
        name: 'Deep Thinking',
        options: [high, enabled],
        currentValue: 'enabled'
      }
    ]
  })
  expect(session.read().models[1]!.chatEfforts).toBeUndefined()
  session.adoptConfigOptions([
    {
      type: 'select',
      id: 'model',
      category: 'model',
      name: 'Model',
      currentValue: 'glm-5.3',
      options: [
        { value: 'glm-5.3', name: 'GLM' },
        { value: 'hy4std', name: 'HY' }
      ]
    },
    ...session.configOptions
  ])
  const { models } = session.read()
  expect(models[0]!.efforts.map(({ value }) => value)).toEqual(['high', 'enabled'])
  expect(models[1]!.efforts).toEqual([])
  expect(models[1]!.chatEfforts).toEqual([{ value: 'high', label: 'High' }])
  expect(
    savedEffectiveEffort({ model: 'hy4std', effort: 'disabled' }, 'codebuddy', {
      inventory: { origin: 'live-session', models, fetchedAt: 1 },
      listedModelIds: ['glm-5.3', 'hy4std']
    })
  ).toBe('disabled')
})
