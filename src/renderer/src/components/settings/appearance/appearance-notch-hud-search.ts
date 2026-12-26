import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

const getNotchHudEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.notchHud.show', 'Show notch activity'),
    description: translate(
      'settings.appearance.notchHud.description',
      'Show active agent icons and ambient status glow at the Mac notch. Click to inspect live progress and usage.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.notchHud.notch', 'notch'],
      ['settings.appearance.notchHud.activity', 'activity'],
      ['settings.appearance.notchHud.hud', 'hud'],
      ['settings.appearance.notchHud.usage', 'usage'],
      ['settings.appearance.notchHud.agents', 'agents'],
      ['settings.appearance.notchHud.dynamicIsland', 'dynamic island']
    ])
  }
])

export function getNotchHudEntries(
  options: { showNotchHud?: boolean } = {}
): SettingsSearchEntry[] {
  const show =
    options.showNotchHud ?? (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  return show ? getNotchHudEntryCatalog() : []
}
