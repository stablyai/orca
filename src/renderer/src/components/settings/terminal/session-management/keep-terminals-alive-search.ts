import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export function getKeepTerminalsAliveSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: t('components.settings.KeepTerminalsAlive.title', 'Keep terminals alive on quit'),
    description: t(
      'components.settings.KeepTerminalsAlive.description',
      'Running terminals and agents continue after you quit and reattach on next launch. Turn off to stop local terminals on quit.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.KeepTerminalsAlive.keywordQuit',
        'quit',
        undefined,
        t
      ),
      ...translateSearchKeyword(
        'components.settings.KeepTerminalsAlive.keywordDaemon',
        'daemon',
        undefined,
        t
      )
    ]
  }
}
