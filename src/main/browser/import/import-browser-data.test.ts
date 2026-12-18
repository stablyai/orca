import { describe, expect, it, vi } from 'vitest'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import type { DetectedBrowser } from '../cookies/sources/browser-cookie-source-profiles'
import { importCookiesCategory, importPasswordsCategory } from './browser-data-import-categories'
import { importBrowserDataFromBrowser } from './import-browser-data'

const BROWSER: DetectedBrowser = {
  family: 'chrome',
  label: 'Chrome',
  cookiesPath: '/tmp/Cookies',
  profiles: [{ name: 'Default', directory: 'Default' }],
  selectedProfile: 'Default'
}

vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  isTeamFeatureBlocked: (flag: string) =>
    flag === ORCA_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport ||
    flag === ORCA_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport
}))
vi.mock('../sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: { getProfile: () => ({ id: 'profile-1' }) }
}))
vi.mock('../cookies/sources/browser-cookie-detection', () => ({
  detectInstalledBrowserByFamily: async () => BROWSER
}))
vi.mock('./browser-data-import-categories', () => ({
  importCookiesCategory: vi.fn(),
  importPasswordsCategory: vi.fn(),
  importHistoryCategory: vi.fn()
}))

describe('importBrowserDataFromBrowser team policy', () => {
  it('refuses cookies and passwords the team turned off without reading the browser', async () => {
    const result = await importBrowserDataFromBrowser(
      {
        profileId: 'profile-1',
        browserFamily: 'chrome',
        categories: { passwords: true, cookies: true, history: false, extensions: false }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: extensions are not selected, so the renderer is never used
      { renderer: {} as Electron.WebContents, isRegisteredSshTarget: async () => true }
    )

    expect(importCookiesCategory).not.toHaveBeenCalled()
    expect(importPasswordsCategory).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      ok: true,
      categories: {
        cookies: { status: 'error', importedCookies: 0, reasonCode: 'blockedByTeamPolicy' },
        passwords: {
          status: 'error',
          imported: 0,
          error: 'Password import is turned off by your team.'
        }
      }
    })
  })
})
