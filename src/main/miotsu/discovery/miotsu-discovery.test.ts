import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MIOTSU_MANIFEST_DEFAULT_TTL_MS,
  MIOTSU_MANIFEST_MAX_TTL_MS,
  MiotsuManifestCache,
  discoverMiotsu,
  miotsuManifestCacheTtlMs
} from './miotsu-discovery'
import type { MiotsuDiscoveryTransport } from './miotsu-discovery-fetch'
import { resolveMiotsuApiRequestUrl } from '../../../shared/miotsu/miotsu-api-request'

const MANIFEST_ORIGIN = 'https://miotsu.example.test'
const INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const MANIFEST = readFileSync(
  path.join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'shared',
    'saelix-connect',
    '__fixtures__',
    'valid',
    'discovery-manifest.json'
  ),
  'utf8'
)

function transportReturning(text: string): MiotsuDiscoveryTransport & { calls: number } {
  const transport = {
    calls: 0,
    async resolve() {
      return ['93.184.216.34']
    },
    async request() {
      transport.calls += 1
      return new Response(text, {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' }
      })
    }
  }
  return transport
}

describe('miotsu manifest cache', () => {
  it('bounds the TTL by max-age, the 24 hour cap and the 15 minute default', () => {
    expect(miotsuManifestCacheTtlMs(null)).toBe(MIOTSU_MANIFEST_DEFAULT_TTL_MS)
    expect(miotsuManifestCacheTtlMs('public, max-age=3600')).toBe(3_600_000)
    expect(miotsuManifestCacheTtlMs('max-age=9999999')).toBe(MIOTSU_MANIFEST_MAX_TTL_MS)
    expect(miotsuManifestCacheTtlMs('no-store')).toBe(0)
  })

  it('keys every entry by installation id and API origin', () => {
    const cache = new MiotsuManifestCache()
    cache.set({
      manifest: JSON.parse(MANIFEST),
      manifestOrigin: MANIFEST_ORIGIN,
      apiOrigin: MANIFEST_ORIGIN,
      cacheControl: 'max-age=60',
      pinnedAddresses: { 'miotsu.example.test': ['93.184.216.34'] },
      now: 1_000
    })
    expect(
      cache.get({ installationId: INSTALLATION, apiOrigin: MANIFEST_ORIGIN }, 1_000)
    ).not.toBeNull()
    expect(
      cache.get({ installationId: INSTALLATION, apiOrigin: 'https://other.example.test' }, 1_000)
    ).toBeNull()
    expect(
      cache.get({ installationId: INSTALLATION, apiOrigin: MANIFEST_ORIGIN }, 61_000)
    ).toBeNull()
  })
})

describe('discoverMiotsu', () => {
  it('connects, caches the validated manifest and reuses it for a known connection', async () => {
    const cache = new MiotsuManifestCache()
    const transport = transportReturning(MANIFEST)
    const first = await discoverMiotsu({
      baseUrl: MANIFEST_ORIGIN,
      transport,
      cache,
      now: 1_000
    })
    expect(first.status).toBe('connected')
    if (first.status !== 'connected') {
      return
    }
    expect(first.cached).toBe(false)
    expect(first.connection.key).toEqual({
      installationId: INSTALLATION,
      apiOrigin: MANIFEST_ORIGIN
    })
    expect(first.connection.pinnedAddresses).toEqual({
      'miotsu.example.test': ['93.184.216.34']
    })
    expect(cache.size).toBe(1)

    let networkCalls = 0
    const offline: MiotsuDiscoveryTransport = {
      async resolve() {
        networkCalls += 1
        return ['93.184.216.34']
      },
      async request() {
        networkCalls += 1
        throw new Error('network must not be used')
      }
    }
    const second = await discoverMiotsu({
      baseUrl: MANIFEST_ORIGIN,
      transport: offline,
      cache,
      knownConnection: first.connection.key,
      now: 2_000
    })
    expect(second).toMatchObject({ status: 'connected', cached: true })
    expect(networkCalls).toBe(0)
  })

  it('retains discovery pins so a later resolution cannot change the API address', async () => {
    let resolutions = 0
    const transport: MiotsuDiscoveryTransport = {
      async resolve() {
        resolutions += 1
        return resolutions === 1 ? ['93.184.216.34'] : ['10.0.0.9']
      },
      async request() {
        return new Response(MANIFEST, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' }
        })
      }
    }
    const result = await discoverMiotsu({ baseUrl: MANIFEST_ORIGIN, transport })
    expect(result.status).toBe('connected')
    if (result.status !== 'connected') {
      return
    }
    expect(resolutions).toBe(1)
    expect(result.connection.pinnedAddresses['miotsu.example.test']).toEqual(['93.184.216.34'])
    expect(
      resolveMiotsuApiRequestUrl(
        result.connection.apiBaseUrl,
        '/issues',
        result.connection.pinnedAddresses
      )
    ).toMatchObject({ ok: true, addresses: ['93.184.216.34'] })
  })

  it('surfaces a cross-origin redirect confirmation before a manifest exists', async () => {
    const transport: MiotsuDiscoveryTransport = {
      async resolve() {
        return ['93.184.216.34']
      },
      async request(url) {
        return url.startsWith(MANIFEST_ORIGIN)
          ? new Response(null, {
              status: 302,
              headers: { location: 'https://api.example.test/.well-known/saelix-connect' }
            })
          : new Response(MANIFEST, {
              status: 200,
              headers: { 'content-type': 'application/json; charset=utf-8' }
            })
      }
    }
    expect(await discoverMiotsu({ baseUrl: MANIFEST_ORIGIN, transport })).toMatchObject({
      status: 'confirmation_required',
      connection: null,
      pending: [{ kind: 'redirect_origin', origin: 'https://api.example.test' }]
    })
  })

  it('reports a copied installation id at another origin as identity_conflict', async () => {
    const result = await discoverMiotsu({
      baseUrl: MANIFEST_ORIGIN,
      transport: transportReturning(MANIFEST),
      knownConnections: [{ installationId: INSTALLATION, apiOrigin: 'https://other.example.test' }]
    })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'identity_conflict' } })
  })

  it('refuses an unsupported protocol major before creating a connection', async () => {
    const result = await discoverMiotsu({
      baseUrl: MANIFEST_ORIGIN,
      transport: transportReturning(MANIFEST.replace('"1.0"', '"2.0"'))
    })
    expect(result).toMatchObject({
      status: 'failed',
      error: { code: 'protocol_incompatible' }
    })
  })

  it('asks for API origin confirmation and proceeds when it is given', async () => {
    const crossOrigin = MANIFEST.replace(
      '"https://miotsu.example.test/api/integrations/saelix-connect/v1"',
      '"https://api.example.test/api/integrations/saelix-connect/v1"'
    )
    const pending = await discoverMiotsu({
      baseUrl: MANIFEST_ORIGIN,
      transport: transportReturning(crossOrigin)
    })
    expect(pending).toMatchObject({
      status: 'confirmation_required',
      pending: [{ kind: 'api_origin', origin: 'https://api.example.test' }]
    })
    expect(
      await discoverMiotsu({
        baseUrl: MANIFEST_ORIGIN,
        transport: transportReturning(crossOrigin),
        confirmedApiOrigin: true
      })
    ).toMatchObject({ status: 'connected' })
  })
})
