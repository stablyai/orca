import { expect, it } from 'vitest'
import { parseTraeModelListing } from './trae-model-listing'

it('preserves TRAE ACP model values without inferring a default or effort menu from the CLI listing', () => {
  const listing = JSON.stringify([
    { name: 'Alpha', config_name: 'a', backend_model: 'a_internal', description: 'Fast' },
    { name: 'Alpha' },
    { config_name: 'missing' },
    { name: '  ' },
    { name: 'Beta', description: null }
  ])
  expect(parseTraeModelListing(listing)).toEqual([
    {
      id: 'Alpha',
      label: 'Alpha',
      description: 'Fast',
      isDefault: false,
      efforts: [],
      effortsKnown: false
    },
    { id: 'Beta', label: 'Beta', isDefault: false, efforts: [], effortsKnown: false }
  ])
})
