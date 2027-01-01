import { expect, it } from 'vitest'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { AcpStructuredOptions } from './acp-structured-options'

const modelConfig = (currentValue: string) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model' as const,
    type: 'select' as const,
    currentValue,
    options: []
  }
]

it('does not restore stale model proof after the provider reports another model', () => {
  const options = new AcpStructuredOptions(GAJAE_CODE_ACP_DIALECT)
  options.adoptSession({ configOptions: modelConfig('openai/previous') }, 'loaded')
  options.adoptOwnWrite('model', 'openai/previous')
  const snapshot = options.captureInputInvalidation('model')
  options.invalidateInput('model')
  options.adoptConfigOptions(modelConfig('openai/other'))
  options.restoreInputInvalidation('model', snapshot)
  expect(options.appliedInput.get('model')).toBeUndefined()
  expect(options.matchesNativeRestoredOption('model', 'openai/previous')).toBe(false)
})

it('restores captured model proof when the provider report did not change', () => {
  const options = new AcpStructuredOptions(GAJAE_CODE_ACP_DIALECT)
  options.adoptSession({ configOptions: modelConfig('openai/previous') }, 'loaded')
  options.adoptOwnWrite('model', 'openai/previous')
  const snapshot = options.captureInputInvalidation('model')
  options.invalidateInput('model')
  options.restoreInputInvalidation('model', snapshot)
  expect(options.appliedInput.get('model')).toBe('openai/previous')
})
