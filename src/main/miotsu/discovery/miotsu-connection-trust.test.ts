import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  parseDiscoveryManifestJson,
  type SaelixConnectManifest
} from '../../../shared/saelix-connect/discovery-manifest'
import { findMiotsuIdentityConflict } from '../../../shared/miotsu/miotsu-connection-key'
import {
  evaluateMiotsuConnectionTrust,
  type MiotsuConnectionTrustOptions
} from './miotsu-connection-trust'

const MANIFEST_ORIGIN = 'https://miotsu.example.test'
const INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'

function validManifest(): SaelixConnectManifest {
  const text = readFileSync(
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
  const result = parseDiscoveryManifestJson(text, { manifestOrigin: MANIFEST_ORIGIN })
  if (!result.ok) {
    throw new Error(JSON.stringify(result.failures))
  }
  return structuredClone(result.manifest)
}

function trust(
  manifest: SaelixConnectManifest,
  options: Omit<MiotsuConnectionTrustOptions, 'manifestOrigin'> = {}
) {
  return evaluateMiotsuConnectionTrust(manifest, {
    manifestOrigin: MANIFEST_ORIGIN,
    ...options
  })
}

describe('miotsu connection trust', () => {
  it('binds the connection to the installation id and normalized API origin', () => {
    const result = trust(validManifest())
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.connection.key).toEqual({
      installationId: INSTALLATION,
      apiOrigin: MANIFEST_ORIGIN
    })
    expect(result.connection.pendingConfirmations).toEqual([])
    expect(result.connection.authentication).toEqual({
      status: 'pinned',
      pin: { type: 'api-key', header: 'x-api-key' }
    })
    expect(result.connection.scopes.accepted).toContain('issue:read')
    expect(result.connection.interfaces.mcp).toBe('absent')
  })

  it('requires confirmation before using a cross-origin API base', () => {
    const manifest = validManifest()
    manifest.api.baseUrl = 'https://api.example.test/api/integrations/saelix-connect/v1'
    const pending = trust(manifest)
    expect(pending.ok).toBe(true)
    if (!pending.ok) {
      return
    }
    expect(pending.connection.apiOrigin).toBe('https://api.example.test')
    expect(pending.connection.pendingConfirmations).toEqual([
      { kind: 'api_origin', origin: 'https://api.example.test' }
    ])
    const confirmed = trust(manifest, { confirmedApiOrigin: true })
    expect(confirmed.ok && confirmed.connection.pendingConfirmations).toEqual([])
  })

  it('requires re-confirmation when the authentication header changes', () => {
    const manifest = validManifest()
    manifest.api.authentication = [{ type: 'api-key', header: 'Authorization', scheme: 'Bearer' }]
    const pending = trust(manifest, {
      pinnedAuthentication: { type: 'api-key', header: 'x-api-key' }
    })
    expect(pending.ok).toBe(true)
    if (!pending.ok) {
      return
    }
    expect(pending.connection.authentication).toEqual({
      status: 'reconfirmation_required',
      pinned: { type: 'api-key', header: 'x-api-key' },
      next: { type: 'api-key', header: 'Authorization', scheme: 'Bearer' }
    })
    expect(pending.connection.pendingConfirmations[0]?.kind).toBe('authentication')

    const confirmed = trust(manifest, {
      pinnedAuthentication: { type: 'api-key', header: 'x-api-key' },
      confirmedAuthentication: true
    })
    expect(confirmed.ok && confirmed.connection.authentication).toEqual({
      status: 'pinned',
      pin: { type: 'api-key', header: 'Authorization', scheme: 'Bearer' }
    })
  })

  it('refuses deferred, unknown and newer capabilities without failing the connection', () => {
    const manifest = validManifest()
    manifest.capabilities.push(
      { name: 'issues.update', version: 1, tier: 'optional' },
      { name: 'future.thing', version: 1, tier: 'optional' },
      { name: 'issues.search', version: 2, tier: 'optional' }
    )
    const result = trust(manifest)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(
      result.connection.capabilities.enabled.map((capability) => capability.name)
    ).not.toContain('issues.update')
    expect(result.connection.capabilities.refused).toEqual([
      { name: 'issues.update', version: 1, reason: 'deferred' },
      { name: 'future.thing', version: 1, reason: 'not_implemented' },
      { name: 'issues.search', version: 2, reason: 'version_not_implemented' }
    ])
  })

  it('refuses a scope outside the v1 set', () => {
    const manifest = validManifest()
    manifest.api.authentication = [
      { type: 'api-key', header: 'x-api-key', scopes: ['issue:read', 'issue:update'] }
    ]
    const result = trust(manifest)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.connection.scopes).toEqual({
      accepted: ['issue:read'],
      refused: ['issue:update']
    })
  })

  it('rejects an uppercase installation UUID', () => {
    const manifest = validManifest()
    manifest.installation.id = INSTALLATION.toUpperCase()
    expect(trust(manifest)).toMatchObject({
      ok: false,
      error: { code: 'identity_invalid', path: '/installation/id' }
    })
  })

  it('rejects a web base on another origin', () => {
    const manifest = validManifest()
    manifest.web.baseUrl = 'https://other.example.test'
    expect(trust(manifest)).toMatchObject({
      ok: false,
      error: { code: 'url_origin_rejected', path: '/web/baseUrl' }
    })
  })

  it('ignores an advertised MCP interface without breaking the connection', () => {
    const manifest = validManifest()
    manifest.interfaces.mcp = {
      available: true,
      url: 'https://miotsu.example.test/mcp',
      transport: 'streamable-http'
    }
    const result = trust(manifest)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.connection.interfaces.mcp).toBe('ignored')
  })

  it('reports a copied installation id at another origin as a conflict', () => {
    const conflict = findMiotsuIdentityConflict(
      [{ installationId: INSTALLATION, apiOrigin: 'https://other.example.test' }],
      { installationId: INSTALLATION, apiOrigin: MANIFEST_ORIGIN }
    )
    expect(conflict).toEqual({
      installationId: INSTALLATION,
      existingApiOrigin: 'https://other.example.test',
      candidateApiOrigin: MANIFEST_ORIGIN
    })
    expect(
      findMiotsuIdentityConflict([{ installationId: INSTALLATION, apiOrigin: MANIFEST_ORIGIN }], {
        installationId: INSTALLATION,
        apiOrigin: MANIFEST_ORIGIN
      })
    ).toBeNull()
  })
})
