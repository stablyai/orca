import type { SettingsSearchEntry } from '../search/settings-search'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { getBrowserPaneSearchEntries } from './browser-search'
import type { BrowserShortcutPlatform } from './routing/browser-terminal-link-action-search'
import { getBrowserUsePaneSearchEntries } from './use/browser-use-search'
import { getBrowserPasswordsSearchEntry } from './passwords/browser-passwords-copy'
import { getBrowserMemorySaverSearchEntry } from './browser-memory-saver-search'
import { getBrowserExtensionsSearchEntry } from './extensions/browser-extensions-search'
import { getRemotePathMappingsSearchEntry } from './routing/remote-path-mappings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

const getMacBrowserPaneSearchEntries = createLocalizedCatalog(() =>
  getBrowserPaneSearchEntries({ isMac: true })
)
const getNonMacBrowserPaneSearchEntries = createLocalizedCatalog(() =>
  getBrowserPaneSearchEntries({ isMac: false })
)

export function getCachedBrowserPaneSearchEntries(
  platform: BrowserShortcutPlatform = { isMac: isMacUserAgent() }
): SettingsSearchEntry[] {
  return platform.isMac ? getMacBrowserPaneSearchEntries() : getNonMacBrowserPaneSearchEntries()
}

const BROWSER_PANE_SEARCH_ENTRY_INDEX = {
  homePage: 0,
  searchEngine: 1,
  defaultZoom: 2,
  linkRouting: 3,
  linkRoutingModifier: 4,
  localhostLabels: 6,
  sessionCookies: 7,
  clientHostedRemote: 8,
  sshWorkspaceRouting: 9
} as const

type BrowserPaneSearchEntryKey = keyof typeof BROWSER_PANE_SEARCH_ENTRY_INDEX

export function getBrowserPaneSettingKeywords(
  key: BrowserPaneSearchEntryKey,
  platform?: BrowserShortcutPlatform
): string[] | undefined {
  return getCachedBrowserPaneSearchEntries(platform)[BROWSER_PANE_SEARCH_ENTRY_INDEX[key]]?.keywords
}

export const getRemoteBrowserPaneSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    ...getBrowserUsePaneSearchEntries(),
    ...getCachedBrowserPaneSearchEntries(),
    getRemotePathMappingsSearchEntry(),
    getBrowserMemorySaverSearchEntry()
  ]
)

export const getBrowserPaneCombinedSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    ...getRemoteBrowserPaneSearchEntries(),
    getBrowserPasswordsSearchEntry(),
    getBrowserExtensionsSearchEntry()
  ]
)
