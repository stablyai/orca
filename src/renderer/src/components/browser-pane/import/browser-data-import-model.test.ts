import { describe, expect, it } from 'vitest'
import {
  buildBrowserImportSourceOptions,
  defaultBrowserImportSourceOption,
  effectiveImportCategories,
  resolveActiveOrcaProfileAccountEmail,
  type DetectedImportBrowser
} from './browser-data-import-model'

const CHROME_MULTI_PROFILE: DetectedImportBrowser = {
  family: 'chrome',
  label: 'Google Chrome',
  profiles: [
    { name: 'Person 1', directory: 'Default' },
    { name: 'Work', directory: 'Profile 1', account: 'alex@example.com' },
    { name: 'Personal', directory: 'Profile 2', account: 'sam@example.org' }
  ],
  selectedProfile: 'Default'
}

describe('resolveActiveOrcaProfileAccountEmail', () => {
  it('returns the cloud email from orcaProfileAuthStatus when loaded', () => {
    expect(
      resolveActiveOrcaProfileAccountEmail({
        orcaProfileAuthStatus: { cloud: { email: 'alex@example.com' } },
        activeOrcaProfileId: 'profile-1',
        orcaProfiles: [{ id: 'profile-1', cloud: { email: 'stale@example.org' } }]
      })
    ).toBe('alex@example.com')
  })

  it('falls back to the active profile in orcaProfiles while auth status is null', () => {
    expect(
      resolveActiveOrcaProfileAccountEmail({
        orcaProfileAuthStatus: null,
        activeOrcaProfileId: 'profile-2',
        orcaProfiles: [
          { id: 'profile-1', cloud: { email: 'sam@example.org' } },
          { id: 'profile-2', cloud: { email: 'alex@example.com' } }
        ]
      })
    ).toBe('alex@example.com')
  })

  it('ignores stale orcaProfiles cloud metadata after sign-out clears authStatus.cloud', () => {
    expect(
      resolveActiveOrcaProfileAccountEmail({
        orcaProfileAuthStatus: {},
        activeOrcaProfileId: 'profile-1',
        orcaProfiles: [{ id: 'profile-1', cloud: { email: 'alex@example.com' } }]
      })
    ).toBeNull()
  })
})

describe('defaultBrowserImportSourceOption', () => {
  it('selects the browser profile matching the active Orca profile account (case-insensitive and trimmed)', () => {
    const browsers = [CHROME_MULTI_PROFILE]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, '  Alex@Example.COM  ')

    expect(picked?.browserFamily).toBe('chrome')
    expect(picked?.profileDirectory).toBe('Profile 1')
  })

  it('tie-breaks multiple profiles matching the same account in one browser using selectedProfile', () => {
    const browsers: DetectedImportBrowser[] = [
      {
        family: 'chrome',
        label: 'Google Chrome',
        profiles: [
          { name: 'Old Work', directory: 'Profile 1', account: 'alex@example.com' },
          { name: 'Active Work', directory: 'Profile 3', account: 'alex@example.com' }
        ],
        selectedProfile: 'Profile 3'
      }
    ]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, 'alex@example.com')

    expect(picked?.profileDirectory).toBe('Profile 3')
  })

  it('prefers an earlier detected browser over a later browser when both match the active account', () => {
    const browsers: DetectedImportBrowser[] = [
      {
        family: 'chrome',
        label: 'Google Chrome',
        profiles: [
          { name: 'Work', directory: 'Profile 1', account: 'alex@example.com' },
          { name: 'Personal', directory: 'Profile 2', account: 'sam@example.org' }
        ],
        selectedProfile: 'Profile 2'
      },
      {
        family: 'edge',
        label: 'Microsoft Edge',
        profiles: [{ name: 'Default', directory: 'Default', account: 'alex@example.com' }],
        selectedProfile: 'Default'
      }
    ]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, 'alex@example.com')

    expect(picked?.browserFamily).toBe('chrome')
    expect(picked?.profileDirectory).toBe('Profile 1')
  })

  it('matches a later browser when earlier browsers do not contain the active account', () => {
    const browsers: DetectedImportBrowser[] = [
      {
        family: 'chrome',
        label: 'Google Chrome',
        profiles: [{ name: 'Person 1', directory: 'Default' }],
        selectedProfile: 'Default'
      },
      {
        family: 'arc',
        label: 'Arc',
        profiles: [{ name: 'Work', directory: 'Profile 2', account: 'alex@example.com' }],
        selectedProfile: 'Profile 2'
      }
    ]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, 'alex@example.com')

    expect(picked?.browserFamily).toBe('arc')
    expect(picked?.profileDirectory).toBe('Profile 2')
  })

  it('falls back to primary browser selectedProfile when active account is missing, blank, or unmatched', () => {
    const browsers: DetectedImportBrowser[] = [
      {
        ...CHROME_MULTI_PROFILE,
        selectedProfile: 'Profile 2'
      },
      {
        family: 'firefox',
        label: 'Firefox',
        profiles: [{ name: 'default-release', directory: 'default-release' }],
        selectedProfile: 'default-release'
      }
    ]
    const options = buildBrowserImportSourceOptions(browsers)

    expect(defaultBrowserImportSourceOption(browsers, options, null)?.profileDirectory).toBe(
      'Profile 2'
    )
    expect(defaultBrowserImportSourceOption(browsers, options, '   ')?.profileDirectory).toBe(
      'Profile 2'
    )
    expect(
      defaultBrowserImportSourceOption(browsers, options, 'nobody@example.net')?.profileDirectory
    ).toBe('Profile 2')
  })

  it('handles non-Chromium browsers without accounts and empty lists', () => {
    const firefoxOnly: DetectedImportBrowser[] = [
      {
        family: 'firefox',
        label: 'Firefox',
        profiles: [
          { name: 'dev-edition', directory: 'dev-edition' },
          { name: 'default-release', directory: 'default-release' }
        ],
        selectedProfile: 'default-release'
      }
    ]
    const options = buildBrowserImportSourceOptions(firefoxOnly)

    expect(
      defaultBrowserImportSourceOption(firefoxOnly, options, 'alex@example.com')?.profileDirectory
    ).toBe('default-release')
    expect(defaultBrowserImportSourceOption([], [], 'alex@example.com')).toBeNull()
  })
})

describe('effectiveImportCategories', () => {
  it('keeps Chromium-only categories enabled for Ego Lite and disables them for Firefox', () => {
    const allSelected = { passwords: true, cookies: true, history: true, extensions: true }

    expect(effectiveImportCategories(allSelected, 'ego-lite')).toEqual({
      passwords: true,
      cookies: true,
      history: true,
      extensions: true
    })
    expect(effectiveImportCategories(allSelected, 'firefox')).toEqual({
      passwords: false,
      cookies: true,
      history: true,
      extensions: false
    })
  })
})
