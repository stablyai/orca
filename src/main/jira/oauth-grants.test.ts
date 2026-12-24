import { jiraRequest, setJiraFetchTransport } from './authenticated-request'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { createJiraOAuthGrants } from './oauth-grants'
import { jiraOAuthProfileDirectory, jiraOAuthSite } from './oauth-site'

afterEach(() => _resetSecretStoreForTests())

it('rotates each profile grant once for concurrent requests and reloads the durable result', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-jira-oauth-'))
  try {
    installSeedKeychain()
    const profileA = jiraOAuthProfileDirectory(join(home, 'installation'), home, 'work-id')
    const profileB = jiraOAuthProfileDirectory(join(home, 'installation'), home, 'personal-id')
    const config = { clientId: 'seed-app', maxTokenSeconds: 600, port: 8765 }
    const resource = { id: 'seed-cloud', url: 'https://seed.atlassian.net', name: 'Seed' }
    const site = jiraOAuthSite(resource, { accountId: 'account', displayName: 'Seed', email: null })
    const refreshed = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      if (url === 'https://auth.atlassian.com/oauth/token') {
        expect(JSON.parse(String(init?.body)).refresh_token).toBe('first-refresh')
        started.resolve()
        return refreshed.promise
      }
      expect(url).toBe('https://api.atlassian.com/oauth/token/accessible-resources')
      return Response.json([{ ...resource, scopes: ['read:jira-work'] }])
    })
    const owner = createJiraOAuthGrants(profileA, config, request)
    await owner.add({ accessToken: 'first-access', refreshToken: 'first-refresh', expiresAt: 1 }, [
      site
    ])
    const [saved] = await owner.sites()
    const first = owner.authorization(saved)
    await started.promise
    const second = owner.authorization(saved)
    refreshed.resolve(
      Response.json({
        access_token: 'second-access',
        refresh_token: 'second-refresh',
        expires_in: 3600
      })
    )
    expect(await Promise.all([first, second])).toEqual([
      'Bearer second-access',
      'Bearer second-access'
    ])
    expect(
      request.mock.calls.filter(([url]) => url === 'https://auth.atlassian.com/oauth/token')
    ).toHaveLength(1)
    const [file] = await readdir(profileA)
    expect((await readFile(join(profileA, file))).toString()).not.toContain('second-refresh')
    const isolated = createJiraOAuthGrants(profileB, config, request)
    expect(await isolated.sites()).toEqual([])
    const personal = jiraOAuthSite(resource, {
      accountId: 'personal',
      displayName: 'Personal',
      email: null
    })
    await isolated.add(
      {
        accessToken: 'personal-access',
        refreshToken: 'personal-refresh',
        expiresAt: Date.now() + 600_000
      },
      [personal]
    )
    const [personalSite] = await isolated.sites()
    await expect(isolated.authorization(saved)).rejects.toThrow('Sign in again')
    await expect(isolated.authorization(personalSite)).resolves.toBe('Bearer personal-access')
    await expect(owner.authorization(personalSite)).rejects.toThrow('Sign in again')
    const restarted = createJiraOAuthGrants(profileA, config, request)
    expect(await restarted.authorization(saved)).toBe('Bearer second-access')
    expect(await restarted.sites()).toEqual([saved])
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

function installSeedKeychain(): void {
  // The desktop keychain adapter is the only storage dependency replaced by the test.
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeSealing: () => ({ kind: 'os-keychain' }),
    describeProtectionGap: () => null,
    encryptString: (text) => Buffer.from(text.split('').toReversed().join('')),
    decryptString: (bytes) => bytes.toString().split('').toReversed().join('')
  })
}

it('recovers after an HTTP outage and restart but does not replay an aged unconfirmed rotation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-jira-outage-'))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  try {
    installSeedKeychain()
    const config = { clientId: 'seed-app', maxTokenSeconds: 600, port: 8765 }
    const resource = { id: 'seed-cloud', url: 'https://seed.atlassian.net', name: 'Seed' }
    const site = jiraOAuthSite(resource, { accountId: 'account', displayName: 'Seed', email: null })
    const tokens = { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: 1 }
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }))
    const store = createJiraOAuthGrants(directory, config, request)
    await store.add(tokens, [site])
    const [saved] = await store.sites()
    await expect(store.authorization(saved)).rejects.toThrow('Try again shortly')
    clock.mockReturnValue(1_600_001)
    request
      .mockResolvedValueOnce(
        Response.json({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600
        })
      )
      .mockResolvedValueOnce(Response.json([{ ...resource, scopes: ['read:jira-work'] }]))
    const restarted = createJiraOAuthGrants(directory, config, request)
    await expect(restarted.authorization(saved)).resolves.toBe('Bearer new-access')
    request.mockRejectedValueOnce(new Error('response unavailable'))
    await expect(restarted.authorization(saved, 'Bearer new-access')).rejects.toThrow(
      'Try again shortly'
    )
    clock.mockReturnValue(1_630_001)
    request.mockResolvedValueOnce(new Response('<h1>Forbidden</h1>', { status: 403 }))
    await expect(
      createJiraOAuthGrants(directory, config, request).authorization(saved, 'Bearer new-access')
    ).rejects.toThrow('Try again shortly')
    clock.mockReturnValue(2_200_002)
    await expect(
      createJiraOAuthGrants(directory, config, request).authorization(saved)
    ).rejects.toThrow('Sign in again')
    expect(request).toHaveBeenCalledTimes(5)
    expect(await restarted.sites()).toMatchObject([{ id: saved.id, oauthStatus: 'sign-in-again' }])
    await restarted.remove(saved.oauthGrantId!)
    await restarted.add(tokens, [site])
    const [newSignIn] = await restarted.sites()
    request.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
    await expect(restarted.authorization(newSignIn)).rejects.toThrow('Sign in again')
    expect(await restarted.sites()).toMatchObject([
      { id: newSignIn.id, oauthStatus: 'sign-in-again' }
    ])
  } finally {
    clock.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps another site usable after a site refusal, and discards a refresh reply after disconnect', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-jira-sites-'))
  try {
    installSeedKeychain()
    const config = { clientId: 'seed-app', maxTokenSeconds: 600, port: 8765 }
    const a = { id: 'one', url: 'https://one.atlassian.net', name: 'One' }
    const b = { id: 'two', url: 'https://two.atlassian.net', name: 'Two' }
    const viewer = { accountId: 'account', displayName: 'Seed', email: null }
    const reply = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const request = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url).endsWith('/accessible-resources')) {
        return Response.json([{ ...b, scopes: ['read:jira-work'] }])
      }
      started.resolve()
      return reply.promise
    })
    const store = createJiraOAuthGrants(directory, config, request)
    await store.add(
      { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: Date.now() + 600_000 },
      [jiraOAuthSite(a, viewer), jiraOAuthSite(b, viewer)]
    )
    const [one, two] = await store.sites()
    await expect(store.reconcileRefusedSite(one, 'Bearer old-access')).rejects.toThrow(
      'no longer accessible'
    )
    await expect(store.authorization(two)).resolves.toBe('Bearer old-access')
    const pending = expect(store.authorization(two, 'Bearer old-access')).rejects.toThrow(
      'Sign in again'
    )
    await started.promise
    await store.remove(two.oauthGrantId!)
    reply.resolve(
      Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 })
    )
    await pending
    expect(await createJiraOAuthGrants(directory, config, request).sites()).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it.each([
  'ECONNREFUSED',
  'invalid_client',
  'invalid_request',
  'HTML 403',
  'plain 400',
  'unknown 401'
])('recovers from %s after recreating the owner outside the rotation window', async (failure) => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-jira-refusal-'))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  try {
    installSeedKeychain()
    const config = { clientId: 'seed-app', maxTokenSeconds: 600, port: 8765 }
    const resource = { id: 'seed-cloud', url: 'https://seed.atlassian.net', name: 'Seed' }
    const site = jiraOAuthSite(resource, {
      accountId: 'account',
      displayName: 'Seed',
      email: null
    })
    const request = vi.fn<typeof fetch>()
    if (failure === 'ECONNREFUSED') {
      request.mockRejectedValue(
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect refused'), { code: failure })
        })
      )
    } else {
      request.mockImplementation(async () => {
        if (failure === 'HTML 403') {
          return new Response('<h1>Forbidden</h1>', { status: 403 })
        }
        if (failure === 'plain 400') {
          return new Response('Bad request', { status: 400 })
        }
        return Response.json({ error: failure }, { status: failure === 'unknown 401' ? 401 : 400 })
      })
    }
    let owner = createJiraOAuthGrants(directory, config, request)
    await owner.add({ accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: 1 }, [
      site
    ])
    const [saved] = await owner.sites()
    await expect(owner.authorization(saved)).rejects.toThrow('Try again shortly')
    clock.mockReturnValue(1_600_001)
    owner = createJiraOAuthGrants(directory, config, request)
    await expect(owner.authorization(saved)).rejects.toThrow('Try again shortly')
    clock.mockReturnValue(2_200_002)
    request
      .mockResolvedValueOnce(
        Response.json({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600
        })
      )
      .mockResolvedValueOnce(Response.json([{ ...resource, scopes: ['read:jira-work'] }]))
    await expect(
      createJiraOAuthGrants(directory, config, request).authorization(saved)
    ).resolves.toBe('Bearer new-access')
    expect(request).toHaveBeenCalledTimes(4)
  } finally {
    clock.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})

it('bounds rotations from a repeatedly refused site and retries it after cooldown', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-jira-cooldown-'))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  try {
    installSeedKeychain()
    const config = { clientId: 'seed-app', maxTokenSeconds: 600, port: 8765 }
    const a = { id: 'one', url: 'https://one.atlassian.net', name: 'One' }
    const b = { id: 'two', url: 'https://two.atlassian.net', name: 'Two' }
    const viewer = { accountId: 'account', displayName: 'Seed', email: null }
    let rotations = 0
    let resourceReads = 0
    let refuseSite = false
    const refreshStarted = Promise.withResolvers<void>()
    const allowRefresh = Promise.withResolvers<void>()
    const olderRequestStarted = Promise.withResolvers<void>()
    const allowOlder401 = Promise.withResolvers<void>()
    const overlappingRetries = Promise.withResolvers<void>()
    const originalsArrived = Promise.withResolvers<void>()
    let originals = 0
    let retryCalls = 0
    const seen: (string | null)[] = []
    const owner = createJiraOAuthGrants(directory, config, async (url) => {
      if (String(url).endsWith('/accessible-resources')) {
        ++resourceReads
        return Response.json(
          [a, b].map((resource) => ({ ...resource, scopes: ['read:jira-work'] }))
        )
      }
      ++rotations
      if (rotations === 1) {
        refreshStarted.resolve()
        await allowRefresh.promise
      }
      return Response.json({
        access_token: `access-${rotations}`,
        refresh_token: `refresh-${rotations}`,
        expires_in: 3600
      })
    })
    await owner.add(
      { accessToken: 'access-0', refreshToken: 'refresh-0', expiresAt: Date.now() + 600_000 },
      [jiraOAuthSite(a, viewer), jiraOAuthSite(b, viewer)]
    )
    const [one, two] = await owner.sites()
    setJiraFetchTransport(async (url, init) => {
      const header =
        init.headers instanceof Headers
          ? init.headers.get('Authorization')
          : new Headers(init.headers).get('Authorization')
      if (url.startsWith(one.apiBaseUrl ?? '')) {
        seen.push(header)
        if (url.endsWith('/slow') && header === 'Bearer access-0') {
          olderRequestStarted.resolve()
          await allowOlder401.promise
        } else if (header === 'Bearer access-0') {
          if (++originals === 3) {
            originalsArrived.resolve()
          }
          await originalsArrived.promise
        }
        if (header === 'Bearer access-0' || (refuseSite && header !== 'Bearer access-3')) {
          return Response.json({ message: 'Seeded site refusal' }, { status: 401 })
        }
      }
      return Response.json({ ok: true })
    })
    const get = (site: typeof one, path = 'myself') =>
      jiraRequest(
        {
          site,
          authorization: '',
          tokenProvider: {
            authorization: (failed) => {
              if (failed === 'Bearer access-0' && ++retryCalls === 3) {
                overlappingRetries.resolve()
              }
              return owner.authorization(site, failed)
            },
            reconcileRefusedSite: (header) => owner.reconcileRefusedSite(site, header)
          }
        },
        `/rest/api/3/${path}`
      )
    const slow = get(one, 'slow')
    await Promise.race([
      olderRequestStarted.promise,
      slow.then(() => {
        throw new Error(`Old request did not pause: ${seen.join()} ${rotations}`)
      })
    ])
    const overlapping = [get(one), get(one), get(one)]
    await refreshStarted.promise
    await overlappingRetries.promise
    allowRefresh.resolve()
    await expect(Promise.all(overlapping)).resolves.toEqual([
      { ok: true },
      { ok: true },
      { ok: true }
    ])
    allowOlder401.resolve()
    await expect(slow).resolves.toEqual({ ok: true })
    expect(rotations).toBe(1)
    expect(seen.filter((header) => header === 'Bearer access-1')).toHaveLength(4)

    refuseSite = true
    await expect(get(one)).rejects.toThrow('Seeded site refusal')
    await expect(get(one)).rejects.toThrow('Seeded site refusal')
    await expect(get(two)).resolves.toEqual({ ok: true })
    expect(rotations).toBe(2)
    expect(resourceReads).toBe(3)
    clock.mockReturnValue(1_015_001)
    await expect(get(one)).resolves.toEqual({ ok: true })
    expect(rotations).toBe(3)
    expect(resourceReads).toBe(4)
  } finally {
    setJiraFetchTransport(null)
    clock.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})
