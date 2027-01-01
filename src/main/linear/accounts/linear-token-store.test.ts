import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const { keepConnectedLinearLogin, readWorkspaceLogin, saveWorkspaceLogin } =
  await import('./linear-login-store')
const { connect, getClients, getStatus, selectWorkspace, testConnection } =
  await import('./linear-account-client')
const { clearToken, loadToken, saveWorkspaceToken } = await import('./linear-token-store')
const { LEGACY_WORKSPACE_ID } = await import('./linear-credential-paths')
const { resetCredentialCaches, saveApiKeyRefusal } = await import('./linear-workspace-registry')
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

function serve(tokenEndpoint: () => Response | Promise<Response>): void {
  setMainHttpClient({
    fetch: async (url, init) => {
      if (url === 'https://api.linear.app/oauth/token') {
        return tokenEndpoint()
      }
      if (new Headers(init?.headers).get('authorization') !== 'Bearer new') {
        return json(401, { errors: [{ message: 'Authentication required' }] })
      }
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
