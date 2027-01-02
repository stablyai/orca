import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import type * as os from 'node:os'
import type * as credentialFiles from '../../credentials/credential-file-io'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY } from '#shared/linear/linear-client-capabilities'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { noClientBrowserPages } from '../../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const listReads = vi.hoisted(() => ({ failures: 0 }))
vi.mock('node:fs/promises', async (actual) => {
  const real = await actual<typeof fsPromises>()
  return {
    ...real,
    readFile: (...args: Parameters<typeof real.readFile>) =>
      String(args[0]).endsWith('linear-workspaces.json') && listReads.failures-- > 0
        ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }))
        : real.readFile(...args)
  }
})

const listWrites = vi.hoisted(() => ({ fail: false }))
vi.mock('../../credentials/credential-file-io', async (actual) => {
  const real = await actual<typeof credentialFiles>()
  return {
    ...real,
    replaceCredentialMetadataFile: (
      ...args: Parameters<typeof real.replaceCredentialMetadataFile>
    ) =>
      listWrites.fail
        ? Promise.reject(new Error('disk full'))
        : real.replaceCredentialMetadataFile(...args)
  }
})

const { disconnectLinearLogin, keepConnectedLinearLogin, readWorkspaceLogin, saveWorkspaceLogin } =
  await import('./linear-login-store')
const { readLinearSignIn } = await import('./linear-sign-in')
const { connect, getClients, getStatus, selectWorkspace, testConnection } =
  await import('./linear-account-client')
const { clearToken, loadToken, saveWorkspaceToken } = await import('./linear-token-store')
const { LEGACY_WORKSPACE_ID, getLegacyViewerPath, getWorkspaceFilePath } =
  await import('./linear-credential-paths')
const { resetLegacyViewerCache } = await import('./linear-legacy-viewer-store')
const {
  getWorkspaceFile,
  inWorkspaceRegistryOrder,
  resetCredentialCaches,
  resetWorkspaceFileCacheToEmpty,
  saveApiKeyRefusal
} = await import('./linear-workspace-registry')
const { RuntimeLinearConnectionCommands } =
  await import('../../runtime/integrations/linear/runtime-linear-connection-commands')
const { RuntimeLinearIssueCommands } =
  await import('../../runtime/integrations/linear/runtime-linear-issue-commands')
const { resolveLinearTeamInput } =
  await import('../../runtime/integrations/linear/linear-team-resolution')
const { LINEAR_METHODS } = await import('../../runtime/rpc/methods/integrations/linear/linear')

const WORKSPACE = 'org-1'
const EXPIRED = { accessToken: 'old', refreshToken: 'r1', expiresAt: 1, clientId: 'client-1' }
const AUTH_ERROR = 'Linear authentication expired for this workspace.'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

function serve(
  tokenEndpoint: () => Response | Promise<Response>,
  meanwhile: () => Promise<void> = async () => {}
): void {
  setMainHttpClient({
    fetch: async (url, init) => {
      if (url === 'https://api.linear.app/oauth/token') {
        return tokenEndpoint()
      }
      if (new Headers(init?.headers).get('authorization') !== 'Bearer new') {
        return json(401, { errors: [{ message: 'Authentication required' }] })
      }
      await meanwhile()
      const organization = { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
      return json(200, {
        data: { viewer: { id: 'u1', displayName: 'Ada', organization }, organization }
      })
    },
    proxySession: () => null
  })
}

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'linear-token-store-'))
  await keepConnectedLinearLogin(EXPIRED, {
    identity: { userId: 'u1', name: 'Ada', handle: 'Ada' },
    workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
  })
})

afterEach(async () => {
  listReads.failures = 0
  listWrites.fail = false
  await clearToken()
  setMainHttpClient(null)
  rmSync(home.dir, { recursive: true, force: true })
})

describe('a saved Linear login whose expired token cannot be refreshed', () => {
  it.each<[string, () => Response]>([
    [
      'the network is down',
      () => {
        throw new TypeError('fetch failed')
      }
    ],
    [
      'the answer is cut off',
      () =>
        new Response(
          new ReadableStream({ start: (controller) => controller.error(new TypeError('reset')) })
        )
    ],
    ['Linear answers 503', () => new Response('down', { status: 503 })],
    ['Linear answers 429', () => json(429, { error: 'rate_limited' })]
  ])('is kept when %s', async (_name, answer) => {
    serve(answer)
    expect(await testConnection(WORKSPACE)).toEqual({
      ok: false,
      error: 'Linear token refresh temporarily unavailable. Please try again.'
    })
    expect(await readWorkspaceLogin(WORKSPACE)).toEqual(EXPIRED)
  })

  it('is cleared when the grant is revoked', async () => {
    serve(() => json(400, { error: 'invalid_grant' }))
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    expect(await readWorkspaceLogin(WORKSPACE)).toBeNull()
    expect(await getStatus()).toMatchObject({ connected: false })
    // Gone without a sign-out: it stays known as stopped, also after a restart, until one.
    resetCredentialCaches()
    expect(await readLinearSignIn(WORKSPACE)).toEqual({ id: WORKSPACE, name: 'Ada', stopped: true })
    await disconnectLinearLogin(WORKSPACE)
    expect(await readLinearSignIn(WORKSPACE)).toBeNull()
  })

  it.each([
    ['Linear ends the login', () => testConnection(WORKSPACE)],
    ['the person disconnects', () => disconnectLinearLogin(WORKSPACE)]
  ])('leaves a workspace list it cannot read alone when %s', async (_name, end) => {
    writeFileSync(getWorkspaceFilePath(), '{"workspaces": [cut off')
    resetWorkspaceFileCacheToEmpty()
    serve(() => json(400, { error: 'invalid_grant' }))
    await end()
    expect(readFileSync(getWorkspaceFilePath(), 'utf-8')).toBe('{"workspaces": [cut off')
    expect(await readWorkspaceLogin(WORKSPACE)).toBeNull()
  })

  it.each([
    ['Linear ends it', () => testConnection(WORKSPACE)],
    ['the person disconnects', () => disconnectLinearLogin(WORKSPACE)]
  ])('is cleared when %s, also when the workspace list cannot be written', async (_name, end) => {
    serve(() => json(400, { error: 'invalid_grant' }))
    listWrites.fail = true
    await end()
    expect(await readWorkspaceLogin(WORKSPACE)).toBeNull()
  })

  it('is the one named, also once ended, and not an old key of the same organization', async () => {
    const path = getLegacyViewerPath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(
      path,
      JSON.stringify({ displayName: 'Old', organizationName: 'Acme', organizationId: WORKSPACE })
    )
    await saveWorkspaceToken(LEGACY_WORKSPACE_ID, 'old-key')
    resetCredentialCaches()
    resetLegacyViewerCache()
    expect(await readLinearSignIn(WORKSPACE)).toEqual({
      id: WORKSPACE,
      name: 'Ada',
      stopped: false
    })
    serve(() => json(400, { error: 'invalid_grant' }))
    await testConnection(WORKSPACE)
    expect(await readLinearSignIn(WORKSPACE)).toEqual({ id: WORKSPACE, name: 'Ada', stopped: true })
    await disconnectLinearLogin(WORKSPACE)
    expect(await readLinearSignIn(WORKSPACE)).toEqual({
      id: LEGACY_WORKSPACE_ID,
      name: 'Old',
      stopped: false
    })
  })

  it('is named by whoever signed in last', async () => {
    await keepConnectedLinearLogin(
      { ...EXPIRED, accessToken: 'new' },
      {
        identity: { userId: 'u2', name: 'Grace', handle: 'grace' },
        workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
      }
    )
    expect(await readLinearSignIn(WORKSPACE)).toEqual({
      id: WORKSPACE,
      name: 'Grace',
      stopped: false
    })
  })

  it('keeps the name of a sign-in made while the one before it was being tested', async () => {
    const signIn = (name: string) =>
      keepConnectedLinearLogin(
        { ...EXPIRED, accessToken: 'new', expiresAt: 4_000_000_000_000 },
        {
          identity: { userId: name, name, handle: name },
          workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
        }
      )
    await signIn('Ada')
    serve(
      () => json(200, {}),
      () => signIn('Grace')
    )
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })
    expect(await readLinearSignIn(WORKSPACE)).toEqual({
      id: WORKSPACE,
      name: 'Grace',
      stopped: false
    })
  })

  it.each<[string, () => Response]>([
    ['the client is refused', () => json(401, { error: 'invalid_client' })],
    ['the answer has no token', () => json(200, {})]
  ])('is kept and reported when %s', async (_name, answer) => {
    serve(answer)
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    expect(await readWorkspaceLogin(WORKSPACE)).toEqual(EXPIRED)
    expect(await getStatus()).toMatchObject({ connected: true, credentialError: AUTH_ERROR })
  })

  it('gives way to a sign-in made during the failed refresh', async () => {
    const signedInAgain = {
      accessToken: 'new',
      refreshToken: 'r2',
      expiresAt: 4_000_000_000_000,
      clientId: 'client-1'
    }
    serve(async () => {
      await saveWorkspaceLogin(WORKSPACE, signedInAgain)
      throw new TypeError('fetch failed')
    })
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })
    expect(await readWorkspaceLogin(WORKSPACE)).toEqual(signedInAgain)
  })
})

describe('a saved Linear API key', () => {
  let accepted: Set<string>
  // Runs while Linear is asked.
  let meanwhile: (() => Promise<unknown>) | undefined

  beforeEach(async () => {
    await clearToken()
    accepted = new Set(['key-1', 'key-2', 'other-key'])
    meanwhile = undefined
    setMainHttpClient({
      fetch: async (_url, init) => {
        const key = new Headers(init?.headers).get('authorization') ?? ''
        const during = meanwhile
        meanwhile = undefined
        await during?.()
        if (!accepted.has(key)) {
          return json(401, { errors: [{ message: 'Authentication required' }] })
        }
        const organization =
          key === 'other-key'
            ? { id: 'org-2', name: 'Other', urlKey: 'other' }
            : { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
        const teams = {
          nodes: [{ id: `${organization.id}-team`, name: 'Engineering', key: 'ENG' }],
          pageInfo: { hasNextPage: false }
        }
        const assignedIssues = {
          nodes: [{ id: `${organization.id}-issue`, updatedAt: '2026-01-01T00:00:00.000Z' }],
          pageInfo: { hasNextPage: false }
        }
        return json(200, {
          data: { viewer: { id: 'u1', displayName: 'Ada', organization, assignedIssues }, teams }
        })
      },
      proxySession: () => null
    })
    expect(await connect('key-1')).toMatchObject({ ok: true })
  })

  it('is the one named until Linear refuses it, then the login that replaces it', async () => {
    await keepConnectedLinearLogin(
      { accessToken: 'new', refreshToken: 'r2', expiresAt: 4_000_000_000_000, clientId: 'c' },
      {
        identity: { userId: 'u2', name: 'Grace', handle: 'grace' },
        workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
      }
    )
    expect(await readLinearSignIn(WORKSPACE)).toEqual({
      id: WORKSPACE,
      name: 'Ada',
      stopped: false
    })
    await saveApiKeyRefusal(WORKSPACE, async () => true)
    expect(await readLinearSignIn(WORKSPACE)).toEqual({
      id: WORKSPACE,
      name: 'Grace',
      stopped: false
    })
  })

  it('keeps the name an older Orca saved it with when a login is read', async () => {
    const list = JSON.parse(readFileSync(getWorkspaceFilePath(), 'utf-8'))
    delete list.workspaces[0].keyName
    writeFileSync(getWorkspaceFilePath(), JSON.stringify(list))
    resetWorkspaceFileCacheToEmpty()
    await inWorkspaceRegistryOrder((upsert) =>
      upsert({ ...list.workspaces[0], displayName: 'Grace' })
    )
    expect(await readLinearSignIn(WORKSPACE)).toEqual({
      id: WORKSPACE,
      name: 'Ada',
      stopped: false
    })
  })

  const signIn = (): Promise<void> =>
    keepConnectedLinearLogin(
      { accessToken: 'new', refreshToken: 'r2', expiresAt: 4_000_000_000_000, clientId: 'c' },
      {
        identity: { userId: 'u1', name: 'Ada', handle: 'Ada' },
        workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
      }
    )

  it('stays disconnected or replaced when a test of it ends later', async () => {
    meanwhile = () => connect('key-2')
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    expect(await loadToken({ force: true, workspaceId: WORKSPACE })).toBe('key-2')
    meanwhile = () => clearToken(WORKSPACE)
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    expect(await loadToken({ force: true, workspaceId: WORKSPACE })).toBeNull()
    expect(await getStatus()).toMatchObject({ connected: false })
    // Also the single key from before workspaces, which a passing test files under its workspace.
    await saveWorkspaceToken(LEGACY_WORKSPACE_ID, 'key-1')
    meanwhile = () => clearToken(LEGACY_WORKSPACE_ID)
    expect(await testConnection(LEGACY_WORKSPACE_ID)).toMatchObject({ ok: false })
    expect(await getStatus()).toMatchObject({ connected: false })
    await saveWorkspaceToken(LEGACY_WORKSPACE_ID, 'key-1')
    expect(await testConnection(LEGACY_WORKSPACE_ID)).toMatchObject({ ok: true })
    expect(await loadToken({ force: true, workspaceId: WORKSPACE })).toBe('key-1')
    await saveWorkspaceToken(LEGACY_WORKSPACE_ID, 'key-1')
    meanwhile = () => connect('key-2')
    expect(await testConnection(LEGACY_WORKSPACE_ID)).toMatchObject({ ok: true })
    expect(await loadToken({ force: true, workspaceId: WORKSPACE })).toBe('key-2')
    expect(await loadToken({ force: true, workspaceId: LEGACY_WORKSPACE_ID })).toBe('key-1')
    // A sign-in too, whose test would put the workspace back into the list.
    for (const change of [() => clearToken(WORKSPACE), () => connect('key-2')]) {
      await clearToken()
      await signIn()
      accepted.add('Bearer new')
      let listed: unknown
      meanwhile = async () => {
        await change()
        listed = await getWorkspaceFile()
      }
      expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
      expect(await getWorkspaceFile()).toEqual(listed)
    }
  })

  it('outlives a refused request and recovers on the next accepted one', async () => {
    const [entry] = await getClients(WORKSPACE)
    accepted.delete('key-1')
    await expect(entry!.client.viewer).rejects.toThrow('Authentication required')
    expect(await getStatus()).toMatchObject({ connected: true, credentialError: AUTH_ERROR })

    accepted.add('key-1')
    const [again] = await getClients(WORKSPACE)
    await expect(again!.client.viewer).resolves.toMatchObject({ id: 'u1' })
    expect((await getStatus()).credentialError).toBeUndefined()
  })

  it.each([1, 2])(
    'is not left refused on disk by an acceptance that overlaps verdict read %i',
    async (overlappedRead) => {
      let refused = true
      let reads = 0
      let acceptance: Promise<void> | undefined
      const accept = (): Promise<void> => {
        refused = false
        return saveApiKeyRefusal(WORKSPACE, async () => refused)
      }
      await saveApiKeyRefusal(WORKSPACE, async () => {
        const verdict = refused
        reads += 1
        if (reads === overlappedRead) {
          acceptance = accept()
        }
        return verdict
      })
      await (acceptance ?? accept())
      resetCredentialCaches()
      expect((await getStatus()).credentialError).toBeUndefined()
    }
  )

  it('gives way to a sign-in made after it was refused', async () => {
    accepted = new Set(['Bearer new'])
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    await signIn()
    // A raised revision is what makes an open list read again.
    expect((await getStatus()).workspaces).toMatchObject([{ credentialRevision: 2 }])
    // A restart forgets what is only in memory.
    for (const restart of [() => {}, resetCredentialCaches, resetCredentialCaches]) {
      restart()
      const [entry] = await getClients(WORKSPACE)
      await expect(entry!.client.viewer).resolves.toMatchObject({ id: 'u1' })
      expect((await getStatus()).credentialError).toBeUndefined()
    }
    // A test with the login re-files the workspace; the key it replaced stays refused.
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })
    resetCredentialCaches()
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })

    accepted = new Set(['key-1'])
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })
  })

  it('does not send an issue elsewhere when it is refused during the team lookup', async () => {
    expect(await connect('other-key')).toMatchObject({ ok: true })
    accepted = new Set(['other-key'])
    await expect(resolveLinearTeamInput('ENG')).rejects.toMatchObject({
      code: 'linear_auth_expired'
    })

    accepted.add('key-1')
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })
    await signIn()
    accepted = new Set(['other-key', 'Bearer new'])
    await expect(resolveLinearTeamInput('ENG')).rejects.toMatchObject({
      code: 'linear_workspace_ambiguous'
    })
  })

  it('is not flagged by a late refusal of the key it replaced', async () => {
    const [stale] = await getClients(WORKSPACE)
    accepted.delete('key-1')
    expect(await connect('key-2')).toMatchObject({ ok: true })
    await getClients(WORKSPACE)
    await expect(stale!.client.viewer).rejects.toThrow('Authentication required')
    expect((await getStatus()).credentialError).toBeUndefined()
  })

  it('flags only the workspace it belongs to', async () => {
    expect(await connect('other-key')).toMatchObject({ ok: true })
    accepted.delete('key-1')
    const [refused] = await getClients(WORKSPACE)
    await expect(refused!.client.viewer).rejects.toThrow('Authentication required')
    expect((await selectWorkspace('org-2')).credentialError).toBeUndefined()
    expect((await selectWorkspace('all')).credentialError).toBe(AUTH_ERROR)
  })

  it('stays in the list when one read of the list fails during another connect', async () => {
    resetWorkspaceFileCacheToEmpty()
    listReads.failures = 1
    expect(await connect('other-key')).toMatchObject({ ok: false })
    expect((await getStatus()).workspaces).toMatchObject([{ id: WORKSPACE }])

    expect(await connect('other-key')).toMatchObject({ ok: true })
    expect((await getStatus()).workspaces).toMatchObject([{ id: WORKSPACE }, { id: 'org-2' }])
  })

  const reconnects = {
    key: async () => (await connect('key-2')).ok,
    login: () =>
      keepConnectedLinearLogin(
        { ...EXPIRED, accessToken: 'new' },
        {
          identity: { userId: 'u2', name: 'Grace', handle: 'grace' },
          workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
        }
      ).then(
        () => true,
        () => false
      )
  }
  it.each(['key', 'login'] as const)(
    'or login stays with its name when a reconnect by %s cannot read the list',
    async (by) => {
      expect(await connect('other-key')).toMatchObject({ ok: true })
      await signIn()
      const list = await getWorkspaceFile()
      resetWorkspaceFileCacheToEmpty()
      listReads.failures = 1
      expect(await reconnects[by]()).toBe(false)
      expect(await loadToken({ force: true, workspaceId: WORKSPACE })).toBe('key-1')
      expect(await readWorkspaceLogin(WORKSPACE)).toMatchObject({
        accessToken: 'new',
        clientId: 'c'
      })
      expect(await getWorkspaceFile()).toEqual(list)
      expect(list.workspaces.map(({ id }) => id)).toEqual([WORKSPACE, 'org-2'])
    }
  )

  it('is left out of the status only for a paired client that cannot show a refusal', async () => {
    expect(await connect('other-key')).toMatchObject({ ok: true })
    accepted.delete('key-1')
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: false })
    const commands = new RuntimeLinearConnectionCommands()
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only the runtime id, the browser routing and the Linear connection and issue commands.
      runtime: Object.assign(commands, {
        linearListIssues: new RuntimeLinearIssueCommands().linearListIssues,
        parts: { host: { getRuntimeId: () => 'runtime-test' }, browser: noClientBrowserPages }
      }) as unknown as OrcaRuntimeService,
      methods: LINEAR_METHODS
    })
    const call = async (
      options: RpcDispatchStreamingOptions,
      method = 'linear.status',
      params?: unknown
    ) => {
      const reply = await dispatcher.dispatch({ id: '1', authToken: 't', method, params }, options)
      return reply.ok ? reply.result : reply.error
    }
    const older = { clientKind: 'runtime', pairedDeviceId: 'desktop-1' } as const
    const newer = {
      ...older,
      clientCapabilities: [LINEAR_REFUSED_WORKSPACES_CLIENT_CAPABILITY]
    }
    const full = {
      connected: true,
      activeWorkspaceId: WORKSPACE,
      selectedWorkspaceId: WORKSPACE,
      credentialError: AUTH_ERROR,
      workspaces: [{ id: WORKSPACE, credentialError: AUTH_ERROR }, { id: 'org-2' }]
    }
    const select = ['linear.selectWorkspace', { workspaceId: WORKSPACE }] as const
    expect(await call(newer, ...select)).toMatchObject(full)
    expect(await call(newer)).toMatchObject(full)
    expect(await call({})).toMatchObject(full)
    const without = {
      connected: true,
      viewer: { organizationId: 'org-2' },
      activeWorkspaceId: 'org-2',
      selectedWorkspaceId: 'org-2',
      workspaces: [{ id: 'org-2' }]
    }
    for (const reply of [await call(older, ...select), await call(older)]) {
      expect(reply).toMatchObject(without)
      expect(reply).not.toHaveProperty('credentialError')
    }
    const listAll = ['linear.listIssues', { filter: 'assigned', workspaceId: 'all' }] as const
    const healthy = { items: [{ id: 'org-2-issue' }] }
    expect(await call(newer, ...listAll)).toMatchObject({
      ...healthy,
      errors: [{ workspaceId: WORKSPACE, type: 'auth' }]
    })
    const olderList = await call(older, ...listAll)
    expect(olderList).toMatchObject(healthy)
    expect(olderList).not.toHaveProperty('errors')

    await clearToken('org-2')
    expect(await call(older)).toMatchObject({ connected: false, viewer: null, workspaces: [] })
    accepted.add('key-1')
    expect(await testConnection(WORKSPACE)).toMatchObject({ ok: true })
    expect(await call(older)).toMatchObject({ connected: true, workspaces: [{ id: WORKSPACE }] })
  })
})

it('keeps a copy of a damaged workspace list and preserves readable rows on the next connect', async () => {
  const list = getWorkspaceFilePath()
  const dir = dirname(list)
  const copies = () =>
    readdirSync(dir).filter((name) => name.startsWith('linear-workspaces.json.corrupt-'))
  const connectLogin = (id: string, name: string) =>
    keepConnectedLinearLogin(
      { ...EXPIRED, accessToken: `token-${id}` },
      {
        identity: { userId: `u-${id}`, name: 'Ada', handle: 'ada' },
        workspace: { id, name, urlKey: id }
      }
    )

  await connectLogin('org-2', 'Beta')
  expect(copies()).toEqual([])

  const parsed: { workspaces: Record<string, unknown>[] } = JSON.parse(readFileSync(list, 'utf-8'))
  const broken = parsed.workspaces.find((workspace) => workspace.id === WORKSPACE)
  expect(broken).toBeDefined()
  delete broken!.displayName
  const damaged = Buffer.from(JSON.stringify(parsed))
  writeFileSync(list, damaged)

  await connectLogin('org-3', 'Gamma')
  expect((await getStatus()).workspaces?.map((workspace) => workspace.id)).toEqual([
    'org-2',
    'org-3'
  ])
  expect(copies().map((name) => readFileSync(join(dir, name)))).toEqual([damaged])

  await connectLogin('org-4', 'Delta')
  expect(copies()).toHaveLength(1)
  writeFileSync(list, '   \n')
  await connectLogin('org-5', 'Epsilon')
  expect(copies()).toHaveLength(1)
  rmSync(list)
  await connectLogin('org-6', 'Zeta')
  expect(copies()).toHaveLength(1)
})

it('still saves login and workspace list together when one list read fails on a warm cache', async () => {
  await getWorkspaceFile()
  listReads.failures = 1
  await keepConnectedLinearLogin(
    { ...EXPIRED, accessToken: 'second-token' },
    {
      identity: { userId: 'u2', name: 'Grace', handle: 'grace' },
      workspace: { id: WORKSPACE, name: 'Acme', urlKey: 'acme' }
    }
  )
  resetCredentialCaches()
  resetWorkspaceFileCacheToEmpty()
  expect(await readWorkspaceLogin(WORKSPACE)).toMatchObject({ accessToken: 'second-token' })
  expect(await readLinearSignIn(WORKSPACE)).toEqual({
    id: WORKSPACE,
    name: 'Grace',
    stopped: false
  })
})

it('keeps only one copy across failed retries on the same damaged workspace list', async () => {
  const list = getWorkspaceFilePath()
  const dir = dirname(list)
  const copies = () =>
    readdirSync(dir).filter((name) => name.startsWith('linear-workspaces.json.corrupt-'))
  const connectLogin = (id: string, name: string) =>
    keepConnectedLinearLogin(
      { ...EXPIRED, accessToken: `token-${id}` },
      {
        identity: { userId: `u-${id}`, name: 'Ada', handle: 'ada' },
        workspace: { id, name, urlKey: id }
      }
    )

  const damaged = Buffer.from('{"workspaces": [broken')
  writeFileSync(list, damaged)
  resetWorkspaceFileCacheToEmpty()

  let tick = 1_700_000_000_000
  const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => ++tick)
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    listWrites.fail = true
    await expect(connectLogin('org-2', 'Beta')).rejects.toThrow('disk full')
    await expect(connectLogin('org-2', 'Beta')).rejects.toThrow('disk full')
    listWrites.fail = false
    await connectLogin('org-2', 'Beta')
    expect(warnSpy).toHaveBeenCalledTimes(1)
  } finally {
    nowSpy.mockRestore()
    warnSpy.mockRestore()
  }

  expect(copies().map((name) => readFileSync(join(dir, name)))).toEqual([damaged])
})
