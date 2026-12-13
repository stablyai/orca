import { expect, it } from 'vitest'
import { parseTraeModelCatalog } from './trae-model-catalog'

it('keeps CLI model identifiers distinct from labels and backend routes', () => {
  expect(
    parseTraeModelCatalog(
      JSON.stringify([
        {
          name: 'Seed-Code-UltraFast',
          config_name: 'Doubao-Seed-Code-UltraFast',
          backend_model: 'private-route'
        },
        { name: 'Seed-Dogfooding-2.0', config_name: null },
        { name: 'DeepSeek-V4-Pro' },
        { name: 'Duplicate', config_name: 'Doubao-Seed-Code-UltraFast' },
        null,
        { name: ' ' }
      ])
    ).map(({ id, label }) => ({ id, label }))
  ).toEqual([
    { id: 'Doubao-Seed-Code-UltraFast', label: 'Seed-Code-UltraFast' },
    { id: 'Seed-Dogfooding-2.0', label: 'Seed-Dogfooding-2.0' },
    { id: 'DeepSeek-V4-Pro', label: 'DeepSeek-V4-Pro' }
  ])
  expect(parseTraeModelCatalog('[]')).toEqual([])
  expect(() => parseTraeModelCatalog('null')).toThrow('invalid model catalog')
})
