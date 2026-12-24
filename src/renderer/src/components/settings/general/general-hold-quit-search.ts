import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

export function getHoldQuitEntries(
  options: { showHoldQuit?: boolean } = {}
): SettingsSearchEntry[] {
  if (!(
    options.showHoldQuit ??
    (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  )) {
    return []
  }
  return [
    {
      title: translate('settings.appearance.holdQuit.title', 'Hold ⌘Q to quit'),
      description: translate(
        'settings.appearance.holdQuit.description',
        'Hold ⌘Q for about a second before quitting. Menu and Dock quits stay immediate.'
      ),
      keywords: searchKeywords([
        [
          'settings.appearance.holdQuit.keyword.quit',
          'quit',
          { aliases: ['Cmd+Q', 'Cmd Q', 'Command Q', '⌘Q', 'exit', 'выход', 'выйти'] }
        ],
        [
          'auto.components.settings.general.search.afa37a34e1',
          'close',
          { aliases: ['закрытие', 'закрыть'] }
        ],
        [
          'auto.components.settings.voice.pane.search.064a9bd94a',
          'hold',
          { aliases: ['удержание', 'удерживать'] }
        ],
        ['settings.appearance.holdQuit.keyword.always', 'always', { aliases: ['всегда'] }],
        ['auto.components.settings.general.search.baa263d6d8', 'agents']
      ])
    }
  ]
}
