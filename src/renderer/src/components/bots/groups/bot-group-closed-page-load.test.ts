import { expect, it } from 'vitest'
import { botRefKey } from '@/lib/bot-hosts'
import { groupClosedReports, groupPagedOwnerLookup } from './bot-group-closed-page-load'

it('only waits for the selected host when twins share a bot id', () => {
  const local = botRefKey({ hostId: 'local', id: 'twin' })
  const paired = botRefKey({ hostId: 'runtime:server', id: 'twin' })
  const scopes = new Map([
    [local, 'local-scope'],
    [paired, 'paired-scope']
  ])

  expect([...groupClosedReports(scopes, [], [paired]).keys()]).toEqual([paired])
})

it('resolves a paged owner to the current member on the same host', () => {
  const local = { hostId: 'local', id: 'twin' } as const
  const paired = { hostId: 'runtime:server', id: 'twin' } as const
  const lookup = groupPagedOwnerLookup([local, paired])

  expect(lookup({ ...local })).toBe(local)
  expect(lookup({ ...paired })).toBe(paired)
  expect(lookup({ hostId: 'runtime:other', id: 'twin' })).toBeUndefined()
  expect(lookup(null)).toBeUndefined()
})
