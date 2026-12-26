import { expect, it } from 'vitest'
import { validateCookieEntry } from './browser-cookie-validation'

it('maps exported expiry, domain scope and names as written', () => {
  const pick = (raw: Record<string, unknown>) => {
    const cookie = validateCookieEntry({ value: 'v', path: '/', ...raw })
    return (
      cookie && { name: cookie.name, domain: cookie.domain, expirationDate: cookie.expirationDate }
    )
  }
  expect([
    pick({ name: 'sid', domain: '.github.com', expires: 1_830_000_000, session: false }),
    pick({ name: 'sid', domain: '.github.com', expires: -1, session: true }),
    pick({ name: 'sid', domain: '.github.com', expires: 0 }),
    pick({ name: 'sid', domain: 'github.com', hostOnly: false, expirationDate: 1_830_000_000 }),
    pick({ name: 'sid', domain: 'github.com', hostOnly: true }),
    pick({ name: ' sid ', domain: 'github.com' })
  ]).toEqual([
    { name: 'sid', domain: '.github.com', expirationDate: 1_830_000_000 },
    { name: 'sid', domain: '.github.com', expirationDate: undefined },
    { name: 'sid', domain: '.github.com', expirationDate: 0 },
    { name: 'sid', domain: '.github.com', expirationDate: 1_830_000_000 },
    { name: 'sid', domain: 'github.com', expirationDate: undefined },
    { name: ' sid ', domain: 'github.com', expirationDate: undefined }
  ])
})

it('reads the partition Playwright writes as a site string', () => {
  const partition = (raw: Record<string, unknown>) =>
    validateCookieEntry({ name: 'p', value: 'v', domain: 'embed.test', secure: true, ...raw })
      ?.partition
  expect([
    partition({ partitionKey: 'https://top.test', _crHasCrossSiteAncestor: false }),
    partition({ partitionKey: 'https://top.test' }),
    partition({ partitionKey: { topLevelSite: 'https://top.test', hasCrossSiteAncestor: true } })
  ]).toEqual([
    {
      status: 'partitioned',
      partitionKey: { topLevelSite: 'https://top.test', hasCrossSiteAncestor: false }
    },
    {
      status: 'partitioned',
      partitionKey: { topLevelSite: 'https://top.test', hasCrossSiteAncestor: true }
    },
    {
      status: 'partitioned',
      partitionKey: { topLevelSite: 'https://top.test', hasCrossSiteAncestor: true }
    }
  ])
})

it('reads a null partitionKey as unpartitioned unless the partition is opaque', () => {
  const status = (raw: Record<string, unknown>) =>
    validateCookieEntry({ name: 'sid', value: 'v', domain: '.example.com', ...raw })?.partition
      .status
  expect([
    status({ partitionKey: null }),
    status({ partitionKey: null, partitionKeyOpaque: true })
  ]).toEqual(['unpartitioned', 'unreadable'])
})
