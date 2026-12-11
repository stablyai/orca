import { expect, it } from 'vitest'
import { CODEBUDDY_ACP_DIALECT } from './codebuddy-dialect'
import { AcpStructuredOptions } from '../options/acp-structured-options'

it('reads each CodeBuddy model’s efforts without replacing the running model’s live choices', () => {
  const options = new AcpStructuredOptions(CODEBUDDY_ACP_DIALECT)
  options.adoptSession({
    models: {
      currentModelId: 'deepseek-v4.1-flash',
      availableModels: [
        {
          modelId: 'deepseek-v4.1-flash',
          name: 'DeepSeek',
          _meta: { effortOptions: [{ value: 'high', name: 'High' }] }
        },
        {
          modelId: 'minimax-m4',
          name: 'MiniMax',
          _meta: {
            effortOptions: [
              { value: 'low', name: 'Low' },
              { value: 'xhigh', name: 'Extra High' },
              { value: 'max', name: 'Max' }
            ]
          }
        },
        { modelId: 'plain', name: 'Plain', _meta: { effortOptions: [] } },
        { modelId: 'legacy', name: 'Legacy' },
        { modelId: 'malformed', name: 'Malformed', _meta: { effortOptions: ['high'] } }
      ]
    },
    configOptions: [
      {
        id: 'thought_level',
        name: 'Thinking Level',
        category: 'thought_level',
        type: 'select',
        currentValue: 'enabled',
        options: [
          { value: 'enabled', name: 'On (default)' },
          { value: 'high', name: 'High' }
        ]
      }
    ]
  })

  expect(
    options.read().models.map(({ id, efforts, effortsKnown }) => [id, efforts, effortsKnown])
  ).toEqual([
    [
      'deepseek-v4.1-flash',
      [
        { value: 'enabled', label: 'On (default)' },
        { value: 'high', label: 'High' }
      ],
      undefined
    ],
    [
      'minimax-m4',
      [
        { value: 'low', label: 'Low' },
        { value: 'xhigh', label: 'Extra High' },
        { value: 'max', label: 'Max' }
      ],
      undefined
    ],
    ['plain', [], undefined],
    ['legacy', [], false],
    ['malformed', [], false]
  ])
})
