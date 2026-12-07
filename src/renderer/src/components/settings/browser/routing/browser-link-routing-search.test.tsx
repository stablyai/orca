import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { matchesSettingsSearch } from '../../search/settings-search'
import { getBrowserPaneSearchEntries } from '../browser-search'
import { getBrowserOpenLinksCopy, getLinkRoutingModifierTitle } from './browser-link-routing-copy'
import { BrowserLinkRoutingModifierSetting } from './BrowserLinkRoutingModifierSetting'
import type * as HttpLinkMode from '@/lib/links/preferences/http-link-mode'

const search = vi.hoisted(() => ({ query: '' }))
vi.mock('@/store/retained-views/app-state-view', () => ({
  useAppStateValue: (select: (state: { settingsSearchQuery: string }) => unknown) =>
    select({ settingsSearchQuery: search.query })
}))
vi.mock('@/lib/links/preferences/http-link-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof HttpLinkMode>()),
  usesHttpLinkMode: () => true
}))

const MAC = { isMac: true }

describe('link settings search', () => {
  it('finds the Open links row by its full "Ask each time" option label', () => {
    expect(matchesSettingsSearch('Ask each time', getBrowserOpenLinksCopy(MAC))).toBe(true)
  })

  it('keeps the modifier row visible in Ask mode for a query its catalog entry matches', () => {
    search.query = 'built-in'
    const catalog = getBrowserPaneSearchEntries(MAC).find(
      (entry) => entry.title === getLinkRoutingModifierTitle(false)
    )
    expect(matchesSettingsSearch(search.query, catalog!)).toBe(true)
    const row = renderToStaticMarkup(
      <BrowserLinkRoutingModifierSetting
        settings={{ openLinksInApp: false, httpLinkClickBehavior: 'ask' }}
        isMac
        updateSettings={() => {}}
      />
    )
    expect(row).toContain('data-settings-row')
  })
})
