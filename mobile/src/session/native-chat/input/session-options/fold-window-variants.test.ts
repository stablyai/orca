import { expect, it } from 'vitest'
import { foldWindowVariants } from './fold-window-variants'

it('folds only 1M rows whose plain model is listed, never one that is default or in use', () => {
  const models = [
    { value: 'claude-opus-5-6[1m]', isDefault: true },
    { value: 'claude-opus-5-6' },
    { value: 'claude-fable-5-2[1m]' },
    { value: 'claude-fable-5-2' },
    { value: 'claude-sonnet-5-6[1m]' },
    { value: 'claude-sonnet-5-6' },
    { value: 'claude-haiku-5-5[1m]' },
    { value: 'gateway/claude-sonnet-5-6[1m]' },
    { value: 'gateway/claude-sonnet-5-6' }
  ]
  const folded = foldWindowVariants(models, ['claude-fable-5-2[1m]', undefined])
  expect(folded.filter((model) => model.legacy).map((model) => model.value)).toEqual([
    'claude-sonnet-5-6[1m]'
  ])
  expect(folded.map((model) => model.value)).toEqual(models.map((model) => model.value))
})
