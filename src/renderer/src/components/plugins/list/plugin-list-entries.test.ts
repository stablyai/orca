import { describe, expect, it } from 'vitest'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginMarketplaceHostListing } from '../../../../../preload/api/plugins/plugin-host-api'
import { translate } from '../../../i18n/i18n'
import {
  matchesPluginSearch,
  pluginListEntryFromInstalled,
  pluginListEntryFromListing
} from './plugin-list-entries'

const baseListing: PluginMarketplaceHostListing = {
  marketplaceSourceId: 'community',
  marketplaceName: 'Community',
  marketplaceOwner: 'stablyai',
  marketplaceCommit: 'a'.repeat(40),
  pluginKey: 'acme.quick-prompts',
  name: 'Quick Prompts',
  description: 'Save reusable prompts.',
  source: { kind: 'git', url: 'https://github.com/acme/quick-prompts.git', ref: 'main' },
  categories: ['panels'],
  keywords: ['snippets', 'slash commands'],
  official: false,
  bundled: false
}

const baseInstalled: PluginHostListEntry = {
  pluginKey: 'local.quick-prompts',
  consentFingerprint: null,
  name: 'Quick Prompts',
  version: '1.0.0',
  publisher: 'local',
  description: 'Save reusable prompts.',
  keywords: ['hotkeys', 'templates'],
  status: 'running',
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  capabilities: [],
  panels: [],
  commands: [],
  hasWorker: false,
  restarts: 0
}

describe('matchesPluginSearch with manifest and catalog keywords', () => {
  it('matches catalog and installed entries by keywords case-insensitively', () => {
    const catalogEntry = pluginListEntryFromListing(baseListing)
    const installedEntry = pluginListEntryFromInstalled(baseInstalled)
    const fallbackEntry = pluginListEntryFromInstalled(
      { ...baseInstalled, keywords: undefined },
      baseListing
    )

    expect(matchesPluginSearch(catalogEntry, 'SNIPPETS', translate)).toBe(true)
    expect(matchesPluginSearch(catalogEntry, 'slash command', translate)).toBe(true)
    expect(matchesPluginSearch(catalogEntry, 'unrelated', translate)).toBe(false)
    expect(matchesPluginSearch(installedEntry, 'hotkeys', translate)).toBe(true)
    expect(matchesPluginSearch(fallbackEntry, 'snippets', translate)).toBe(true)
  })
})
