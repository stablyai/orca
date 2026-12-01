import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SecretSealing } from '../../../shared/secure-storage/secret-store'
import { MiotsuConnectionService } from './miotsu-connection-service'
import {
  fakeMiotsuServer,
  manifestFromFixture,
  memorySecretStore,
  readTree,
  temporaryCredentialStore,
  TEST_MANIFEST_ORIGIN,
  testToken
} from './miotsu-credential-test-fixture'

const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('Miotsu connection service', () => {
  it('connects, reports status, disconnects and revokes the remote token', async () => {
    const { store, directory } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport,
      now: () => Date.parse('2026-06-01T12:00:00.000Z')
    })
    const token = testToken()

    const connected = await service.connect({
      baseUrl: TEST_MANIFEST_ORIGIN,
      token,
      account: 'work',
      expiresAt: '2026-09-01T00:00:00.000Z'
    })
    expect(connected.ok).toBe(true)
    if (connected.ok) {
      expect(connected.status).toMatchObject({
        installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        apiOrigin: TEST_MANIFEST_ORIGIN,
        account: 'work',
        level: 4,
        expiresAt: '2026-09-01T00:00:00.000Z',
        credentialPresent: true
      })
    }

    const status = await service.status()
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.connections).toHaveLength(1)
      expect(status.credentialProtection).toEqual({ kind: 'os-keychain' })
      expect(JSON.stringify(status)).not.toContain(token)
    }

    const disconnected = await service.disconnect({ account: 'work' })
    expect(disconnected).toMatchObject({ ok: true, revoked: true })

    expect(
      server.requests.some(
        (request) => request.method === 'DELETE' && request.url.endsWith('/tokens/current')
      )
    ).toBe(true)
    const after = await service.status()
    expect(after.ok && after.connections).toHaveLength(0)
    const files = await readTree(directory)
    expect(files.some((file) => file.text.includes(token))).toBe(false)
    expect(files.some((file) => file.path.endsWith('.enc'))).toBe(false)
  })

  it('isolates a second account on the same instance', async () => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })

    expect(
      (
        await service.connect({
          baseUrl: TEST_MANIFEST_ORIGIN,
          token: testToken(),
          account: 'work'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await service.connect({
          baseUrl: TEST_MANIFEST_ORIGIN,
          token: testToken(),
          account: 'personal'
        })
      ).ok
    ).toBe(true)

    const status = await service.status()
    expect(status.ok && status.connections.map((connection) => connection.account).sort()).toEqual([
      'personal',
      'work'
    ])

    expect((await service.disconnect({ account: 'work' })).ok).toBe(true)
    const remaining = await service.status()
    expect(remaining.ok && remaining.connections.map((connection) => connection.account)).toEqual([
      'personal'
    ])
  })

  it('requires explicit re-confirmation when the manifest changes the authentication header', async () => {
    const { store } = await trackStore()
    const first = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: first.transport,
      apiTransport: first.transport
    })
    const token = testToken()
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token })).ok).toBe(true)

    const changedManifest = manifestFromFixture()
    const changedApi = changedManifest.api
    if (typeof changedApi !== 'object' || changedApi === null || Array.isArray(changedApi)) {
      throw new Error('the manifest fixture has no api object')
    }
    changedManifest.api = {
      ...changedApi,
      authentication: [{ type: 'api-key', header: 'Authorization', scheme: 'Bearer' }]
    }
    const changed = fakeMiotsuServer({ manifest: changedManifest })
    const changedService = new MiotsuConnectionService({
      store,
      discoveryTransport: changed.transport,
      apiTransport: changed.transport
    })

    const refused = await changedService.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.error.code).toBe('confirmation_required')
    }
    expect(changed.requests.some((request) => request.url.includes('/projects?limit=1'))).toBe(
      false
    )

    const confirmed = await changedService.connect({
      baseUrl: TEST_MANIFEST_ORIGIN,
      token,
      confirmAuthentication: true
    })
    expect(confirmed.ok).toBe(true)
    const probe = changed.requests.find((request) => request.url.includes('/projects?limit=1'))
    expect(probe?.headers.authorization).toBe(`Bearer ${token}`)
    expect(probe?.headers['x-api-key']).toBeUndefined()
  })

  it.each([
    {
      status: 401,
      body: { error: { code: 'unauthenticated' } },
      expected: 'reauth_required',
      clearsToken: true
    },
    {
      status: 403,
      body: { error: { code: 'insufficient_scope' } },
      expected: 'insufficient_scope',
      clearsToken: false
    },
    {
      status: 403,
      body: { error: { code: 'forbidden' } },
      expected: 'forbidden',
      clearsToken: false
    },
    {
      status: 404,
      body: { error: { code: 'not_found' } },
      expected: 'not_visible',
      clearsToken: false
    },
    {
      status: 409,
      body: { error: { code: 'conflict' } },
      expected: 'conflict',
      clearsToken: false
    },
    {
      status: 412,
      body: { error: { code: 'precondition_failed' } },
      expected: 'precondition_failed',
      clearsToken: false
    }
  ])('maps an API $status to $expected', async ({ status, body, expected, clearsToken }) => {
    const { store } = await trackStore()
    let verifyResponse = jsonResponse({ items: [] }, 200)
    const server = fakeMiotsuServer({ verify: () => verifyResponse })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })).ok).toBe(
      true
    )

    verifyResponse = jsonResponse(body, status)
    const verified = await service.verify()
    expect(verified.ok).toBe(false)
    if (!verified.ok) {
      expect(verified.error.code).toBe(expected)
      expect(verified.error.status).toBe(status)
    }

    const statusAfter = await service.status()
    expect(statusAfter.ok).toBe(true)
    if (statusAfter.ok) {
      expect(statusAfter.connections).toHaveLength(1)
      expect(statusAfter.connections[0].credentialPresent).toBe(!clearsToken)
    }
  })

  it('keeps the local connection when remote revocation fails', async () => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({
      revoke: () => jsonResponse({ error: { code: 'server_error' } }, 500)
    })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })).ok).toBe(
      true
    )

    const disconnected = await service.disconnect()
    expect(disconnected.ok).toBe(false)
    if (!disconnected.ok) {
      expect(disconnected.error.code).toBe('revocation_failed')
      expect(disconnected.kept).toBe(true)
    }

    const status = await service.status()
    expect(status.ok && status.connections).toHaveLength(1)
    expect(status.ok && status.connections[0].credentialPresent).toBe(true)
  })

  it('maps a network or TLS failure to a typed transport error and keeps the connection', async () => {
    const { store } = await trackStore()
    let failVerify = false
    const server = fakeMiotsuServer({
      verify: () => {
        if (failVerify) {
          throw Object.assign(new Error('self-signed certificate'), {
            code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
          })
        }
        return jsonResponse({ items: [] }, 200)
      }
    })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })).ok).toBe(
      true
    )

    failVerify = true
    const verified = await service.verify()
    expect(verified.ok).toBe(false)
    if (!verified.ok) {
      expect(verified.error.code).toBe('transport')
      expect(verified.error.detail).toBe('tls_untrusted')
    }

    const status = await service.status()
    expect(status.ok && status.connections[0].credentialPresent).toBe(true)
  })

  it('never puts the token in a response, a log line or a file', async () => {
    const { store, directory } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    const token = testToken()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const connected = await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token })
    const status = await service.status()
    const verified = await service.verify()

    expect(JSON.stringify(connected)).not.toContain(token)
    expect(JSON.stringify(status)).not.toContain(token)
    expect(JSON.stringify(verified)).not.toContain(token)
    expect(log).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    const files = await readTree(directory)
    expect(files.some((file) => file.text.includes(token))).toBe(false)
  })

  it('refuses to connect when the OS keychain is unavailable', async () => {
    const { store, directory } = await trackStore({
      kind: 'none',
      reason: 'no OS keychain is available'
    })
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })

    const connected = await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })
    expect(connected.ok).toBe(false)
    if (!connected.ok) {
      expect(connected.error.code).toBe('keychain_unavailable')
    }
    expect(server.requests).toHaveLength(0)
    expect(await readTree(directory)).toHaveLength(0)
  })
})

async function trackStore(
  sealing: SecretSealing = { kind: 'os-keychain' }
): Promise<Awaited<ReturnType<typeof temporaryCredentialStore>>> {
  const created = await temporaryCredentialStore(memorySecretStore(sealing))
  directories.push(created.directory)
  return created
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}
