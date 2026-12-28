import { Palette } from 'lucide-react'
import { afterAll, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { buildSettingsNavigationMetadata } from './build-settings-navigation-metadata'
import { buildSettingsSearchResults, rankSettingsSearchResults } from './settings-search-results'

afterAll(() => setRendererUiLanguage('en'))

// Regression: a translation that gave a page and its setting one title silently unlisted the setting's terms.
it('finds a page by the terms of its settings in each language', async () => {
  for (const [language, query, page] of [
    ['zh-Hant', 'share this computer', 'servers'],
    ['zh-Hant', '共用此電腦', 'servers'],
    ['zh', 'share this computer', 'servers'],
    ['en', 'android qr', 'mobile'],
    // English found this before the fix.
    ['en', 'share this computer', 'servers']
  ] as const) {
    await setRendererUiLanguage(language)
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const results = buildSettingsSearchResults(sections, () => undefined)
    const pages = rankSettingsSearchResults(query, results).map(({ section }) => section.id)
    expect(pages, `${language}: ${query}`).toContain(page)
  }
})

it('gives settings with one title one row with all their terms, without changing the entries', () => {
  const first = { title: 'Theme', keywords: ['color'] }
  const second = { title: 'Theme', description: 'Dark mode', keywords: ['night'] }
  const results = buildSettingsSearchResults(
    [
      {
        id: 'appearance',
        title: 'Appearance',
        description: '',
        icon: Palette,
        group: 'app',
        searchEntries: [first, second]
      }
    ],
    () => undefined
  )
  for (const query of ['color', 'dark mode', 'night', 'color night']) {
    const titles = rankSettingsSearchResults(query, results).map(({ entry }) => entry.title)
    expect(titles, query).toEqual(['Theme'])
  }
  expect(first).toEqual({ title: 'Theme', keywords: ['color'] })
})
