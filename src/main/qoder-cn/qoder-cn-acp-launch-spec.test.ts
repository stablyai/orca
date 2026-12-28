import { expect, it } from 'vitest'
import { parseQoderCnModelListing } from './qoder-cn-acp-launch-spec'

it('keeps a clipped custom Auto distinct from the default and skips ambiguous model IDs', () => {
  const settings = Buffer.from(
    JSON.stringify({
      providers: {
        'qoder-custom-alpha': {
          models: [
            { model: 'flash', displayName: 'Auto' },
            { model: 'large-a', displayName: 'Large' },
            { model: 'large-b', displayName: 'Large ' }
          ]
        }
      }
    })
  )
  const listing = 'Auto (qoder-custom-alp…)\nAuto\nLarge (qoder-custom-alpha/large-…)'
  expect(
    parseQoderCnModelListing(listing, settings).map(({ id, isDefault }) => [id, isDefault])
  ).toEqual([
    ['qoder-custom-alpha/flash', false],
    ['Auto', true]
  ])
})
