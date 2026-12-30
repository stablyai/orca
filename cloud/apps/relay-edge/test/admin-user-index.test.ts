// The erasure index's signed admin ops through the Worker: list-hosts, index-host (backfill),
// erase-user-index. Same token checks and single-use jti as the host ops.
import { createHash, randomBytes } from 'node:crypto'
import { SignJWT } from 'jose'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ADMIN_JTI_MAX } from '../src/admin-jti'
import { EDGE_URL, baseEnv, hostNamespace, stubObjectGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { default: worker, HostRelay, UserHosts } = await import('../src/index')

const HOST = 'AbCdEfGhIjKlMnOp'
const OTHER = 'QrStUvWxYz012345'
const ADMIN_KEY = 'k'.repeat(40)
const ADMIN_ISSUER = 'https://director.test.invalid'
const ERASE_KEY = randomBytes(36).toString('base64url')
const ERASE_ISSUER = 'https://erasure.test.invalid'
const LOOKUP_KEY = randomBytes(36).toString('base64url')
const LOOKUP_ISSUER = 'https://lookup.test.invalid'

beforeAll(() => {
  stubObjectGlobals()
})

type Signed = { op: string; body: string; key?: string; issuer?: string; jti?: string | null }

async function sign({
  op,
  body,
  key = ADMIN_KEY,
  issuer = ADMIN_ISSUER,
  jti = randomBytes(12).toString('base64url')
}: Signed): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({
    purpose: 'edge-admin',
    op,
    bodySha256: createHash('sha256').update(body).digest('base64url'),
    ...(jti === null ? {} : { jti })
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setAudience('orca-relay-edge-admin')
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(new TextEncoder().encode(key))
}

function edge(overrides: Record<string, unknown> = {}) {
  const env: Record<string, unknown> = {
    ...baseEnv('{"keys":[]}'),
    ERASE_SIGNING_KEY: ERASE_KEY,
    ERASE_ISSUER,
    LOOKUP_SIGNING_KEY: LOOKUP_KEY,
    LOOKUP_ISSUER,
    ...overrides
  }
  const hosts = hostNamespace((ctx) => new HostRelay(ctx, env))
  const users = hostNamespace((ctx) => new UserHosts(ctx, env))
  env.HOST_RELAY = hosts.namespace
  env.USER_HOSTS = users.namespace
  const call = async (path: string, body: object, token?: string) => {
    const raw = JSON.stringify(body)
    const auth = token ?? (await sign({ op: path, body: raw }))
    const response = await worker.fetch(
      new Request(`${EDGE_URL}/__admin/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${auth}`, 'content-length': String(raw.length) },
        body: raw
      }),
      env
    )
    return {
      status: response.status,
      body: response.status === 200 || response.status === 409 ? await response.json() : null
    }
  }
  return { env, hosts, users, call }
}

describe('erasure index admin ops', () => {
  it('refuses a missing, wrong-key, wrong-op or wrong-body token (401) and a malformed body (400)', async () => {
    const e = edge()
    const body = { userId: 'user-1', relayHostId: HOST }
    const raw = JSON.stringify(body)
    expect((await e.call('index-host', body, 'not.a.token')).status).toBe(401)
    expect(
      (
        await e.call(
          'index-host',
          body,
          await sign({ op: 'index-host', body: raw, key: 'x'.repeat(40) })
        )
      ).status
    ).toBe(401)
    expect(
      (await e.call('index-host', body, await sign({ op: 'list-hosts', body: raw }))).status
    ).toBe(401)
    expect(
      (await e.call('index-host', body, await sign({ op: 'index-host', body: '{}' }))).status
    ).toBe(401)
    expect((await e.call('index-host', { userId: 'user-1', relayHostId: 'short' })).status).toBe(
      400
    )
    expect((await e.call('list-hosts', { userId: 'user-1', extra: 1 })).status).toBe(400)
    expect(e.users.objects.size).toBe(0)
  })

  it('the erasure job key signs list-hosts and erase-user-index, never index-host', async () => {
    const e = edge()
    const user = JSON.stringify({ userId: 'user-1' })
    const erasure = { key: ERASE_KEY, issuer: ERASE_ISSUER }
    expect(
      (
        await e.call(
          'list-hosts',
          { userId: 'user-1' },
          await sign({ op: 'list-hosts', body: user, ...erasure })
        )
      ).status
    ).toBe(200)
    expect(
      (
        await e.call(
          'erase-user-index',
          { userId: 'user-1' },
          await sign({ op: 'erase-user-index', body: user, ...erasure })
        )
      ).status
    ).toBe(200)
    const index = JSON.stringify({ userId: 'user-1', relayHostId: HOST })
    expect(
      (
        await e.call(
          'index-host',
          { userId: 'user-1', relayHostId: HOST },
          await sign({ op: 'index-host', body: index, ...erasure })
        )
      ).status
    ).toBe(401)
  })

  it('the lookup key signs list-hosts with a jti, and no other op', async () => {
    const e = edge()
    await e.call('index-host', { userId: 'user-1', relayHostId: HOST })
    const lookup = { key: LOOKUP_KEY, issuer: LOOKUP_ISSUER }
    const user = { userId: 'user-1' }
    const listed = (over: Partial<Signed> = {}) =>
      sign({ op: 'list-hosts', body: JSON.stringify(user), ...lookup, ...over })
    expect(await e.call('list-hosts', user, await listed())).toMatchObject({
      status: 200,
      body: { relayHostIds: [HOST] }
    })
    expect((await e.call('list-hosts', user, await listed({ jti: null }))).status).toBe(401)
    expect((await e.call('list-hosts', user, await listed({ issuer: ERASE_ISSUER }))).status).toBe(
      401
    )
    // Well-formed for each op, so only the key can be what refuses it.
    const host = { relayHostId: HOST }
    const bodies: Record<string, object> = {
      assign: { ...user, ...host, cellId: 'edge', assignmentEpoch: 1, devices: [] },
      export: host,
      erase: { ...user, ...host },
      drain: host,
      verify: { ...host, kind: 'resume', tokenHash: 'a'.repeat(43) },
      inspect: { ...user, ...host },
      'index-host': { ...user, relayHostId: OTHER },
      'erase-user-index': user
    }
    for (const [op, body] of Object.entries(bodies)) {
      const token = await sign({ op, body: JSON.stringify(body), ...lookup })
      expect([op, (await e.call(op, body, token)).status]).toEqual([op, 401])
    }
    // Both ops take the same body, so a list token must not pass on the erase route.
    expect((await e.call('erase-user-index', user, await listed())).status).toBe(401)
    expect((await e.call('list-hosts', user)).body).toMatchObject({ relayHostIds: [HOST] })
  })

  it('lookups are single use and cannot use up the ids an erasure needs', async () => {
    const e = edge()
    const user = { userId: 'user-1' }
    await e.call('index-host', { ...user, relayHostId: HOST })
    const listed = () =>
      sign({
        op: 'list-hosts',
        body: JSON.stringify(user),
        key: LOOKUP_KEY,
        issuer: LOOKUP_ISSUER
      })
    const token = await listed()
    expect((await e.call('list-hosts', user, token)).status).toBe(200)
    expect((await e.call('list-hosts', user, token)).body).toEqual({ outcome: 'replay' })
    for (let i = 1; i < ADMIN_JTI_MAX; i++) {
      await e.call('list-hosts', user, await listed())
    }
    expect((await e.call('list-hosts', user, await listed())).body).toEqual({ outcome: 'jti_full' })
    expect((await e.call('erase-user-index', user)).body).toEqual({ outcome: 'erased' })
  })

  it('a bad lookup key is ignored and never stops the relay', async () => {
    const user = { userId: 'user-1' }
    for (const key of ['short', ADMIN_KEY, ERASE_KEY]) {
      const e = edge({ LOOKUP_SIGNING_KEY: key })
      const token = await sign({
        op: 'list-hosts',
        body: JSON.stringify(user),
        key,
        issuer: LOOKUP_ISSUER
      })
      expect((await e.call('list-hosts', user, token)).status).toBe(401)
      expect((await worker.fetch(new Request(`${EDGE_URL}/health`), e.env)).status).toBe(200)
    }
  })

  it('a token is single use: a replay is 409 replay and changes nothing', async () => {
    const e = edge()
    const index = JSON.stringify({ userId: 'user-1', relayHostId: HOST })
    const token = await sign({ op: 'index-host', body: index, jti: 'jti-index-0123456789' })
    expect(
      (await e.call('index-host', { userId: 'user-1', relayHostId: HOST }, token)).status
    ).toBe(200)
    expect(await e.call('index-host', { userId: 'user-1', relayHostId: HOST }, token)).toEqual({
      status: 409,
      body: { outcome: 'replay' }
    })
    const list = await sign({
      op: 'list-hosts',
      body: JSON.stringify({ userId: 'user-1' }),
      jti: 'jti-list-0123456789ab'
    })
    expect((await e.call('list-hosts', { userId: 'user-1' }, list)).status).toBe(200)
    expect(await e.call('list-hosts', { userId: 'user-1' }, list)).toEqual({
      status: 409,
      body: { outcome: 'replay' }
    })
    const erase = await sign({
      op: 'erase-user-index',
      body: JSON.stringify({ userId: 'user-1' }),
      jti: 'jti-erase-0123456789a'
    })
    await e.call('index-host', { userId: 'user-1', relayHostId: OTHER })
    const erasing = await e.call('erase-user-index', { userId: 'user-1' }, erase)
    expect(erasing.status).toBe(200)
    // The erase wiped the index with its jtis: a copy finds an empty index and erases nothing more.
    expect((await e.call('erase-user-index', { userId: 'user-1' }, erase)).status).toBe(200)
    expect(await e.call('list-hosts', { userId: 'user-1' })).toEqual({
      status: 200,
      body: { relayHostIds: [] }
    })
  })
})
