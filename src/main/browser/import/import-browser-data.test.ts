import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { DetectedBrowser } from '../cookies/sources/browser-cookie-source-profiles'

const mockState = vi.hoisted(() => ({
  detectInstalledBrowserByFamily: vi.fn(),
  importChromiumCookies: vi.fn(),
  importCookiesIntoSshRoutePartition: vi.fn(),
  readChromiumBrowserPasswords: vi.fn(),
  vaultImportRows: vi.fn(),
  readBrowserHistory: vi.fn(),
  getProfile: vi.fn(),
  updateProfileSource: vi.fn(),
  profileIdForPartition: vi.fn(),
  ensureSessionInitialized: vi.fn()
}))

vi.mock('../sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: {
    getProfile: mockState.getProfile,
    updateProfileSource: mockState.updateProfileSource,
    profileIdForPartition: mockState.profileIdForPartition,
    ensureSessionInitialized: mockState.ensureSessionInitialized
  }
}))

vi.mock('../cookies/sources/browser-cookie-detection', () => ({
  detectInstalledBrowserByFamily: mockState.detectInstalledBrowserByFamily,
  selectBrowserProfile: vi.fn(async (browser: DetectedBrowser) => browser)
}))

vi.mock('../cookies/chromium/import-cookies', () => ({
  importChromiumCookies: mockState.importChromiumCookies
}))

vi.mock('../cookies/route-partition/browser-ssh-route-cookie-import', () => ({
  importCookiesIntoSshRoutePartition: mockState.importCookiesIntoSshRoutePartition
}))

vi.mock('../../browser-passwords/browser-password-chromium-import', () => ({
  readChromiumBrowserPasswords: mockState.readChromiumBrowserPasswords
}))

vi.mock('../../browser-passwords/browser-password-vault-access', () => ({
  browserPasswordVaultFor: () => ({
    availability: () => ({ available: true }),
    importRows: mockState.vaultImportRows
  })
}))

vi.mock('./browser-history-import', () => ({
  readBrowserHistory: mockState.readBrowserHistory
}))

vi.mock('../cookies/session-restore/browser-session-cookie-save-now', () => ({
  saveSessionCookiesAfterImport: vi.fn(async () => {})
}))

vi.mock('../cookies/refresh/browser-cookie-refresh', () => ({
  prepareCookieRefresh: vi.fn(),
  finishCookieRefresh: vi.fn(),
  recordBrowserCookieImport: vi.fn(async () => {})
}))

vi.mock('../cookies/refresh/browser-cookie-import-record', () => ({
  readCookieImportPartitionGeneration: () => 0
}))

import { importCookiesFromBrowser } from '../cookies/browser-cookie-import'
import { importBrowserDataFromBrowser } from './import-browser-data'

const ROOT = '/orca-browser-data-import-policy-test'

const FAKE_CHROME: DetectedBrowser = {
  family: 'chrome',
  label: 'Google Chrome',
  cookiesPath: '/fake/chrome/Default/Cookies',
  rootPath: '/fake/chrome',
  profiles: [{ name: 'Person 1', directory: 'Default' }],
  selectedProfile: 'Default'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: extensions import is disabled in these tests, so renderer is never accessed.
const FAKE_RENDERER = {} as Electron.WebContents

function setTeamFlags(flags: Record<string, boolean>): void {
  const cloud = {
    userId: 'user_1',
    cloudProfileId: 'cloud_1',
    email: 'member@example.test',
    linkedAt: 1,
    activeOrgId: 'org_1'
  }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud }
  initializeActiveTeamProfile(
    ROOT,
    profile
  )({
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity: cloud,
    capabilities: {
      flags: { team_settings: true, ...flags },
      teamPolicy: { orgIds: ['org_1'] },
      refreshedAt: 1
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockState.getProfile.mockReturnValue({
    id: 'default',
    label: 'Default',
    scope: 'default',
    partition: 'persist:browser-default'
  })
  mockState.profileIdForPartition.mockReturnValue('default')
  mockState.ensureSessionInitialized.mockResolvedValue(undefined)
  mockState.detectInstalledBrowserByFamily.mockResolvedValue(FAKE_CHROME)
  mockState.importChromiumCookies.mockResolvedValue({
    ok: true,
    summary: { importedCookies: 3, skippedCookies: 0, domains: ['example.com'] }
  })
  mockState.importCookiesIntoSshRoutePartition.mockResolvedValue({
    ok: true,
    summary: { importedCookies: 2, skippedCookies: 0, domains: ['example.com'] }
  })
  mockState.readChromiumBrowserPasswords.mockResolvedValue({
    ok: true,
    rows: [{ origin: 'https://example.com', username: 'alice', password: 'secret' }],
    undecryptable: 0
  })
  mockState.vaultImportRows.mockReturnValue({
    ok: true,
    value: { imported: 1, duplicates: 0, conflicts: 0, invalid: 0 }
  })
  mockState.readBrowserHistory.mockResolvedValue({
    ok: true,
    entries: [{ url: 'https://example.com', title: 'Example', visitedAt: 1000 }],
    skippedCount: 0
  })
})

afterEach(() => {
  const profile = createDefaultLocalOrcaProfile(1)
  initializeActiveTeamProfile(ROOT, profile)(undefined)
  observeActiveTeamSession(ROOT, profile.id, undefined)
})

describe('unified browser data import team policy enforcement', () => {
  it.each<{
    name: string
    flags: Record<string, boolean>
    categories: { passwords: boolean; cookies: boolean; history: boolean; extensions: boolean }
    sshTargetId?: string
    expectCookiesBlocked: boolean
    expectPasswordsBlocked: boolean
  }>([
    {
      name: 'cookieImport off blocks cookies while history and passwords proceed',
      flags: { [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport]: false },
      categories: { passwords: true, cookies: true, history: true, extensions: false },
      sshTargetId: undefined,
      expectCookiesBlocked: true,
      expectPasswordsBlocked: false
    },
    {
      name: 'cookieImport off blocks SSH-routed cookies without calling SSH route import',
      flags: { [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport]: false },
      categories: { passwords: false, cookies: true, history: false, extensions: false },
      sshTargetId: 'ssh-host-1',
      expectCookiesBlocked: true,
      expectPasswordsBlocked: false
    },
    {
      name: 'passwordImport off blocks passwords while cookies proceed',
      flags: { [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport]: false },
      categories: { passwords: true, cookies: true, history: false, extensions: false },
      sshTargetId: undefined,
      expectCookiesBlocked: false,
      expectPasswordsBlocked: true
    },
    {
      name: 'both flags off block both categories',
      flags: {
        [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport]: false,
        [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport]: false
      },
      categories: { passwords: true, cookies: true, history: false, extensions: false },
      sshTargetId: undefined,
      expectCookiesBlocked: true,
      expectPasswordsBlocked: true
    }
  ])(
    '$name',
    async ({ flags, categories, sshTargetId, expectCookiesBlocked, expectPasswordsBlocked }) => {
      setTeamFlags(flags)

      const result = await importBrowserDataFromBrowser(
        {
          profileId: 'default',
          browserFamily: 'chrome',
          ...(sshTargetId ? { sshTargetId } : {}),
          categories
        },
        { renderer: FAKE_RENDERER, isRegisteredSshTarget: async () => true }
      )

      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }

      if (expectCookiesBlocked) {
        expect(result.categories.cookies).toMatchObject({
          status: 'error',
          importedCookies: 0,
          reasonCode: 'blockedByTeamPolicy'
        })
        if (sshTargetId) {
          expect(mockState.importCookiesIntoSshRoutePartition).not.toHaveBeenCalled()
        } else {
          expect(mockState.importChromiumCookies).not.toHaveBeenCalled()
          expect(mockState.updateProfileSource).not.toHaveBeenCalled()
        }
      } else if (categories.cookies) {
        expect(result.categories.cookies?.status).toBe('success')
        expect(result.categories.cookies?.importedCookies).toBe(3)
      }

      if (expectPasswordsBlocked) {
        expect(result.categories.passwords).toMatchObject({
          status: 'error',
          imported: 0,
          error: 'Password import is turned off by your team.'
        })
        expect(mockState.readChromiumBrowserPasswords).not.toHaveBeenCalled()
        expect(mockState.vaultImportRows).not.toHaveBeenCalled()
      } else if (categories.passwords) {
        expect(result.categories.passwords?.status).toBe('success')
        expect(result.categories.passwords?.imported).toBe(1)
      }

      if (categories.history) {
        expect(result.categories.history?.status).toBe('success')
        expect(result.categories.history?.importedCount).toBe(1)
      }
    }
  )

  it('refuses writing passwords if browser.passwordImport flips off while reading', async () => {
    mockState.readChromiumBrowserPasswords.mockImplementationOnce(async () => {
      setTeamFlags({ [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport]: false })
      return {
        ok: true,
        rows: [{ origin: 'https://example.com', username: 'alice', password: 'secret' }],
        undecryptable: 0
      }
    })

    const result = await importBrowserDataFromBrowser(
      {
        profileId: 'default',
        browserFamily: 'chrome',
        categories: { passwords: true, cookies: false, history: false, extensions: false }
      },
      { renderer: FAKE_RENDERER, isRegisteredSshTarget: async () => false }
    )

    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.categories.passwords).toMatchObject({
      status: 'error',
      imported: 0,
      error: 'Password import is turned off by your team.'
    })
    expect(mockState.vaultImportRows).not.toHaveBeenCalled()
  })

  it('blocks direct importCookiesFromBrowser when browser.cookieImport is false and allows it when unset', async () => {
    setTeamFlags({ [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport]: false })
    const blocked = await importCookiesFromBrowser(FAKE_CHROME, 'persist:browser-default')
    expect(blocked).toMatchObject({ ok: false, reasonCode: 'blockedByTeamPolicy' })
    expect(mockState.ensureSessionInitialized).not.toHaveBeenCalled()
    expect(mockState.importChromiumCookies).not.toHaveBeenCalled()

    setTeamFlags({})
    const allowed = await importCookiesFromBrowser(FAKE_CHROME, 'persist:browser-default')
    expect(allowed.ok).toBe(true)
    expect(mockState.importChromiumCookies).toHaveBeenCalledTimes(1)
  })
})
