import { describe, expect, it } from 'vitest'
import {
  buildBrowserImportSourceOptions,
  defaultBrowserImportSourceOption,
  type DetectedImportBrowser
} from './browser-data-import-model'

const CHROME_MULTI_PROFILE: DetectedImportBrowser = {
  family: 'chrome',
  label: 'Google Chrome',
  profiles: [
    { name: 'Person 1', directory: 'Default' },
    { name: 'stably.dev', directory: 'Profile 1', account: 'jinjing@stably.ai' },
    { name: 'Personal', directory: 'Profile 2', account: 'other@example.com' }
  ],
  selectedProfile: 'Default'
}

describe('defaultBrowserImportSourceOption', () => {
  it('selects the browser profile matching the active Orca profile account (case-insensitive and trimmed)', () => {
    const browsers = [CHROME_MULTI_PROFILE]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, '  Jinjing@Stably.AI  ')

    expect(picked?.browserFamily).toBe('chrome')
    expect(picked?.profileDirectory).toBe('Profile 1')
  })

  it('tie-breaks multiple profiles matching the same account in one browser using selectedProfile', () => {
    const browsers: DetectedImportBrowser[] = [
      {
        family: 'chrome',
        label: 'Google Chrome',
        profiles: [
          { name: 'Old Work', directory: 'Profile 1', account: 'jinjing@stably.ai' },
          { name: 'Active Work', directory: 'Profile 3', account: 'jinjing@stably.ai' }
        ],
        selectedProfile: 'Profile 3'
      }
    ]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, 'jinjing@stably.ai')

    expect(picked?.profileDirectory).toBe('Profile 3')
  })

  it('prefers an earlier detected browser over a later browser when both match the active account', () => {
    const browsers: DetectedImportBrowser[] = [
      {
        family: 'chrome',
        label: 'Google Chrome',
        profiles: [
          { name: 'Work', directory: 'Profile 1', account: 'jinjing@stably.ai' },
          { name: 'Personal', directory: 'Profile 2', account: 'personal@example.com' }
        ],
        selectedProfile: 'Profile 2'
      },
      {
        family: 'edge',
        label: 'Microsoft Edge',
        profiles: [{ name: 'Default', directory: 'Default', account: 'jinjing@stably.ai' }],
        selectedProfile: 'Default'
      }
    ]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, 'jinjing@stably.ai')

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
        profiles: [{ name: 'Work', directory: 'Profile 2', account: 'jinjing@stably.ai' }],
        selectedProfile: 'Profile 2'
      }
    ]
    const options = buildBrowserImportSourceOptions(browsers)

    const picked = defaultBrowserImportSourceOption(browsers, options, 'jinjing@stably.ai')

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
      defaultBrowserImportSourceOption(browsers, options, 'nobody@stably.ai')?.profileDirectory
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
      defaultBrowserImportSourceOption(firefoxOnly, options, 'jinjing@stably.ai')?.profileDirectory
    ).toBe('default-release')
    expect(defaultBrowserImportSourceOption([], [], 'jinjing@stably.ai')).toBeNull()
  })
})
