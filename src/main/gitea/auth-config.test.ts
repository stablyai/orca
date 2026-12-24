import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getGiteaAuthConfig,
  giteaApiBaseUrlForRepo,
  setGiteaApiBaseUrlResolver
} from './auth-config'
import { getGiteaAuthStatus } from './client'
import { normalizeGiteaApiBaseUrlSetting } from '../../shared/source-control/gitea-settings'
import { reconcileSourceControlSettingsUpdate } from '../persistence/applying-settings/source-control-settings'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'

describe('Gitea auth config and settings validation (STA-21665, STA-21666)', () => {
  // Reads start the login shell: never the developer's own profile.
  beforeEach(() => {
    vi.stubEnv('SHELL', '/usr/bin/true')
  })
  afterEach(() => {
    setGiteaApiBaseUrlResolver(null)
    vi.unstubAllEnvs()
  })

  it('guards non-string resolver values without throwing in getGiteaAuthConfig, giteaApiBaseUrlForRepo, and getGiteaAuthStatus', async () => {
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', '')
    vi.stubEnv('ORCA_GITEA_TOKEN', '')
    for (const invalidValue of [123, true, {}, ['https://git.example.com']]) {
      setGiteaApiBaseUrlResolver(() => invalidValue)
      await expect(getGiteaAuthConfig()).resolves.toEqual({
        apiBaseUrl: null,
        apiBaseUrlFromEnv: false,
        token: null
      })
      await expect(
        giteaApiBaseUrlForRepo({ apiBaseUrl: 'https://git.example.com/api/v1' })
      ).resolves.toBe('https://git.example.com/api/v1')
      await expect(getGiteaAuthStatus()).resolves.toMatchObject({
        configured: false,
        authenticated: false,
        account: null,
        baseUrl: null,
        baseUrlFromEnv: false,
        tokenConfigured: false
      })
    }
  })

  it('reports baseUrlFromEnv accurately when ORCA_GITEA_API_BASE_URL overrides settings', async () => {
    vi.stubEnv('ORCA_GITEA_TOKEN', '')
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'not-a-url')
    setGiteaApiBaseUrlResolver(() => 'https://settings.example.com')

    await expect(getGiteaAuthConfig()).resolves.toEqual({
      apiBaseUrl: null,
      apiBaseUrlFromEnv: true,
      token: null
    })
    await expect(getGiteaAuthStatus()).resolves.toMatchObject({
      configured: false,
      baseUrl: null,
      baseUrlFromEnv: true
    })
  })

  it('normalizes valid and invalid persisted giteaApiBaseUrl values', () => {
    expect(normalizeGiteaApiBaseUrlSetting('  https://git.company.com/sub/  ')).toBe(
      'https://git.company.com/sub'
    )
    expect(normalizeGiteaApiBaseUrlSetting('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(normalizeGiteaApiBaseUrlSetting('')).toBeNull()
    expect(normalizeGiteaApiBaseUrlSetting(null)).toBeNull()
    expect(normalizeGiteaApiBaseUrlSetting(42)).toBeNull()
    expect(normalizeGiteaApiBaseUrlSetting({ url: 'https://git.company.com' })).toBeNull()
    expect(normalizeGiteaApiBaseUrlSetting('javascript:alert(1)')).toBeNull()
    expect(normalizeGiteaApiBaseUrlSetting('https://user:pass@git.company.com')).toBeNull()

    const updates: Partial<GlobalSettings> = {}
    // A renderer or older client can send any JSON value, whatever the declared type says.
    Reflect.set(updates, 'giteaApiBaseUrl', 123)
    reconcileSourceControlSettingsUpdate(getDefaultSettings('/home/orca'), updates)
    expect(updates.giteaApiBaseUrl).toBeNull()
  })
})
