import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getTerminalShellHistorySearchEntry } from '../terminal-shell-history-search'

export function getTerminalLimitSearchKeywords(t?: Translate): string[] {
  return searchKeywords(
    [
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['settings.terminal.limit.search.limit', 'limit'],
      ['settings.terminal.limit.search.maximum', 'maximum'],
      ['settings.terminal.limit.search.pty', 'pty'],
      ['settings.terminal.limit.search.capacity', 'capacity']
    ],
    t
  )
}

export function getHeavyCommandSearchKeywords(t?: Translate): string[] {
  return [
    ...translateSearchKeyword('heavyCommands.search.queue', 'queue', undefined, t),
    ...translateSearchKeyword('heavyCommands.search.build', 'build', undefined, t),
    ...translateSearchKeyword('heavyCommands.search.test', 'test', undefined, t),
    ...translateSearchKeyword('heavyCommands.search.memory', 'memory', undefined, t),
    ...translateSearchKeyword('heavyCommands.search.workers', 'workers', undefined, t),
    ...translateSearchKeyword('heavyCommands.search.heavy', 'heavy', undefined, t),
    ...translateSearchKeyword('heavyCommands.search.concurrency', 'concurrency', undefined, t)
  ]
}

export const getTerminalAdvancedSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('heavyCommands.title', 'Heavy commands'),
    description: translate(
      'heavyCommands.description',
      'Share host resources between tests, builds and installs without limiting your agents.'
    ),
    keywords: getHeavyCommandSearchKeywords()
  },
  {
    title: translate('settings.terminal.limit.label', 'Maximum running terminals'),
    description: translate(
      'settings.terminal.limit.description',
      'Limits your running terminals across projects on this host.'
    ),
    keywords: getTerminalLimitSearchKeywords()
  },
  {
    title: translate('auto.components.settings.terminal.search.edd38f8bb8', 'Scrollback rows'),
    description: translate(
      'auto.components.settings.terminal.search.f7d56b6281',
      'Retained desktop terminal rows.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.cde233f5da', 'scrollback'],
      ['auto.components.settings.terminal.search.rows', 'rows'],
      ['auto.components.settings.terminal.search.fffdff40a7', 'buffer'],
      ['auto.components.settings.terminal.search.56fff3d113', 'memory']
    ])
  },
  {
    title: translate('auto.components.settings.terminal.search.10344a316c', 'Word separators'),
    description: translate(
      'auto.components.settings.terminal.search.3ab64c47d8',
      'Characters treated as word boundaries for double-click selection.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.7286cd2566', 'word'],
      ['auto.components.settings.terminal.search.d4aeafac10', 'separator'],
      ['auto.components.settings.terminal.search.4ed3e239a8', 'boundary'],
      ['auto.components.settings.terminal.search.d2a366c7f9', 'double-click'],
      ['auto.components.settings.terminal.search.affb14efd4', 'selection']
    ])
  },
  ...(isWebClientLocation() ? [] : [getTerminalShellHistorySearchEntry()])
])

export const getTerminalMacOptionSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.terminal.search.9bd7229927', 'Option as Alt'),
    description: translate(
      'auto.components.settings.terminal.search.1f8b00f5ce',
      'Use Option for Alt/Esc shortcuts or special characters, like Ghostty’s macos-option-as-alt.'
    ),
    keywords: [
      ...searchKeywords([
        ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
        ['auto.components.settings.terminal.search.b37edfc65a', 'option'],
        ['auto.components.settings.terminal.search.c4427dc5ff', 'alt'],
        ['auto.components.settings.terminal.search.38f1b4f4cb', 'key'],
        ['auto.components.settings.terminal.search.7ace5beec9', 'meta'],
        ['auto.components.settings.terminal.search.983d45cf4c', 'compose'],
        ['auto.components.settings.terminal.search.1ab57a0fbd', 'mac'],
        ['auto.components.settings.terminal.search.d8d6f7a3c5', 'macos'],
        ['auto.components.settings.terminal.search.abaa24752d', 'keyboard'],
        ['auto.components.settings.terminal.search.dd4f6cb541', 'german'],
        ['auto.components.settings.terminal.search.b3b94cfcb5', 'international'],
        ['auto.components.settings.terminal.search.fae142a354', 'readline']
      ]),
      // Keep product names searchable without translation.
      'Ghostty',
      'ghostty'
    ]
  }
])

export const TERMINAL_MAC_YEN_SETTING_ID = 'terminal-mac-jis-yen-to-backslash'

export const getTerminalMacYenSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: TERMINAL_MAC_YEN_SETTING_ID,
    title: translate(
      'auto.components.settings.terminal.search.694b8764ac',
      'JIS Yen (¥) to Backslash (\\)'
    ),
    description: translate(
      'auto.components.settings.terminal.search.063914c486',
      'Controls whether pressing the JIS Yen (¥) key sends a backslash (\\) instead.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.9c35f56625', 'yen'],
      ['auto.components.settings.terminal.search.98059d0944', 'backslash'],
      ['auto.components.settings.terminal.search.24f7977756', 'japanese'],
      ['auto.components.settings.terminal.search.abaa24752d', 'keyboard'],
      ['auto.components.settings.terminal.search.1ab57a0fbd', 'mac'],
      ['auto.components.settings.terminal.search.d8d6f7a3c5', 'macos'],
      ['auto.components.settings.terminal.search.b495dc6a9f', 'jis'],
      ['auto.components.settings.terminal.search.4cec42dbf7', 'intl']
    ])
  }
])
