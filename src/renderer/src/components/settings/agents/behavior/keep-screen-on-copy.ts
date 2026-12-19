import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export const KEEP_SCREEN_ON_SEARCH_ENTRY_ID = 'keep-screen-on'

export function getKeepScreenOnTitle(t: Translate = translate): string {
  return t('settings.keepScreenOn.title', 'Keep the screen on')
}

export function getKeepScreenOnDescription(
  needsScreenOn = false,
  t: Translate = translate
): string {
  return needsScreenOn
    ? t(
        'settings.keepScreenOn.descriptionRequired',
        'This computer can go to sleep when its screen turns off, so Quibo keeps the screen on whenever it keeps the computer awake.'
      )
    : t(
        'settings.keepScreenOn.description',
        'The screen stays on while Quibo keeps this computer awake. When this is off, the screen can turn off and lock.'
      )
}

export function getKeepScreenOnSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      { key: 'settings.keepScreenOn.keywordScreen', fallback: 'screen' },
      { key: 'settings.keepScreenOn.keywordLock', fallback: 'lock' },
      { key: 'auto.components.settings.agents.search.ff8de8a2ad', fallback: 'display' },
      { key: 'auto.components.settings.agents.search.66b6b82eb4', fallback: 'awake' },
      { key: 'auto.components.settings.agents.search.dbc8aca6b0', fallback: 'sleep' },
      { key: 'auto.components.settings.agents.search.0d1c334987', fallback: 'lid' }
    ],
    t
  )
}

export function getKeepScreenOnSearchEntry() {
  return {
    title: getKeepScreenOnTitle(),
    id: KEEP_SCREEN_ON_SEARCH_ENTRY_ID,
    description: getKeepScreenOnDescription(),
    keywords: getKeepScreenOnSearchKeywords()
  }
}
