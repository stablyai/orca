import { mkdir, mkdtemp, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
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

vi.mock('../cookies/sources/installed-browser-detection', () => ({
  detectInstalledBrowserByFamily: mockState.detectInstalledBrowserByFamily
}))

vi.mock('../cookies/sources/browser-cookie-detection', () => ({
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
import {
  discoverImportFolder,
  folderHistorySource,
  isCurrentFolderProfile
} from './browser-import-folder-discovery'
import { readExtensionSettingsMap } from './browser-extensions-discovery'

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

describe('user-selected import folder', () => {
  it('rejects profile redirects through metadata, junctions and a swapped directory', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-import-'))
    try {
      const root = join(base, 'User Data')
      const outside = join(base, 'Outside')
      const work = join(root, 'Work')
      await mkdir(outside)
      await mkdir(work, { recursive: true })
      await writeFile(join(outside, 'History'), '')
      await writeFile(join(work, 'History'), '')
      await symlink(outside, join(root, 'Linked'), 'junction')
      await writeFile(
        join(root, 'Local State'),
        JSON.stringify({
          profile: { info_cache: { '../Outside': {}, Linked: {}, Work: {} } }
        })
      )

      const found = await discoverImportFolder(root)
      expect(found).toMatchObject([{ name: 'Work', format: 'chromium' }])
      if (!Array.isArray(found)) {
        throw new Error('Expected an importable profile')
      }
      await rename(work, join(root, 'Previous'))
      await symlink(outside, work, 'junction')
      expect(await isCurrentFolderProfile(found[0])).toBe(false)
    } finally {
      await removeTree(base)
    }
  })

  it.skipIf(process.platform === 'win32')(
    'never follows linked history sidecars or extension lists',
    async () => {
      const base = await mkdtemp(join(tmpdir(), 'orca-import-'))
      try {
        const root = join(base, 'Profile')
        await mkdir(root)
        const outside = join(base, 'Outside')
        await writeFile(outside, '{"extensions":{"settings":{}}}')
        await writeFile(join(root, 'History'), '')
        await symlink(outside, join(root, 'History-wal'))
        await symlink(outside, join(root, 'Secure Preferences'))
        const found = await discoverImportFolder(root)
        if (!Array.isArray(found)) {
          throw new Error('Expected an importable profile')
        }
        expect(await folderHistorySource(found[0])).toEqual({ issue: 'unreadable' })
        expect(await readExtensionSettingsMap(root)).toBeNull()
      } finally {
        await removeTree(base)
      }
    }
  )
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

it('counts readable logins in preview when optional blacklisted_by_user or scheme columns are absent', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { DatabaseSync } = await import('node:sqlite')
  const { countProfilePasswords } =
    await import('../cookies/sources/source-sites/browser-cookie-source-sites')
  const dir = mkdtempSync(join(tmpdir(), 'orca-pw-preview-'))
  try {
    const db = new DatabaseSync(join(dir, 'Login Data'))
    db.exec(
      'CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB);' +
        "INSERT INTO logins VALUES ('https://example.com', 'alice', X'656E63');" +
        "INSERT INTO logins VALUES ('https://federated.example', 'bob', X'');"
    )
    db.close()
    expect(countProfilePasswords(dir)).toBe(1)

    const partial = mkdtempSync(join(tmpdir(), 'orca-pw-preview-partial-'))
    try {
      const db2 = new DatabaseSync(join(partial, 'Login Data'))
      db2.exec(
        'CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER);' +
          "INSERT INTO logins VALUES ('https://example.com', 'alice', X'656E63', 0);" +
          "INSERT INTO logins VALUES ('https://never.example', 'bob', X'656E63', 1);"
      )
      db2.close()
      expect(countProfilePasswords(partial)).toBe(1)
    } finally {
      rmSync(partial, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
