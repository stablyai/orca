import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { createJiraOAuthGrants, jiraOAuthProfileDirectory } from './oauth-grants'
import { jiraOAuthSite } from './oauth-site'

afterEach(() => _resetSecretStoreForTests())

it('rotates each profile grant once for concurrent requests and reloads the durable result', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-jira-oauth-'))
  try {
    // The desktop keychain adapter is the only storage dependency replaced by the test.
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeSealing: () => ({ kind: 'os-keychain' }),
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(text.split('').toReversed().join('')),
      decryptString: (bytes) => bytes.toString().split('').toReversed().join('')
    })
    const profileA = jiraOAuthProfileDirectory(join(home, 'profile-a'), home)
    const profileB = jiraOAuthProfileDirectory(join(home, 'profile-b'), home)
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
    await expect(isolated.authorization(saved)).rejects.toThrow('Sign in again')
    const restarted = createJiraOAuthGrants(profileA, config, request)
    expect(await restarted.authorization(saved)).toBe('Bearer second-access')
    expect(await restarted.sites()).toEqual([saved])
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
