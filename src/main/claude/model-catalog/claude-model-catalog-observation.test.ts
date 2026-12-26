import { expect, it } from 'vitest'
import { readClaudeCatalogObservation } from './claude-model-catalog-observation'

it('uses initialize models only when Claude did not return a list_models reply', () => {
  const replies = new Map<string, unknown>([
    ['orca-signin-discovery', { models: [{ value: 'gateway/custom', displayName: 'Custom' }] }]
  ])
  const read = () => readClaudeCatalogObservation(replies, {}, 'system')
  expect(read().models.map(({ id, label }) => [id, label])).toEqual([['gateway/custom', 'Custom']])
  replies.set('orca-model-discovery', null)
  expect(read().models.map(({ id }) => id)).toEqual(['gateway/custom'])

  replies.set('orca-model-discovery', { models: [{ value: 'listed' }] })
  expect(read().models.map(({ id }) => id)).toEqual(['listed'])

  replies.set('orca-model-discovery', { models: [] })
  expect(read).toThrow('claude listed no models')
  replies.set('orca-model-discovery', { models: [{ value: 'gateway/custom', disabled: true }] })
  expect(read).toThrow('claude listed no models')
})
