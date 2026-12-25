import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export type BrowserShortcutPlatform = {
  isMac: boolean
}

export function getTerminalLinkActionSearchKeywords(
  platform: BrowserShortcutPlatform,
  t?: Translate
): string[] {
  return [
    ...searchKeywords(
      [
        ['auto.components.settings.browser.search.2d2d995c58', 'browser'],
        ['auto.components.settings.browser.search.bea27bac4b', 'links'],
        ['auto.components.settings.browser.search.terminalLinkActions.terminal', 'terminal'],
        ['auto.components.settings.browser.search.terminalLinkActions.chat', 'chat'],
        ['auto.components.settings.browser.search.terminalLinkActions.click', 'click'],
        ['auto.components.settings.browser.search.terminalLinkActions.actions', 'actions'],
        ['auto.components.settings.browser.search.terminalLinkActions.popover', 'popover'],
        ['auto.components.settings.browser.search.terminalLinkActions.menu', 'menu'],
        ['auto.components.settings.browser.search.terminalLinkActions.disable', 'disable']
      ],
      t
    ),
    'link click behavior',
    'open directly',
    'modifier-click only',
    'middle click',
    'mouse 3',
    platform.isMac ? 'cmd' : 'ctrl',
    ...(platform.isMac
      ? searchKeywords(
          [
            [
              'auto.components.settings.BrowserTerminalLinkActionsSetting.requireCmdClickForFilesLabel',
              'Require ⌘-click for files',
              { aliases: ['require cmd-click'] }
            ]
          ],
          t
        )
      : searchKeywords(
          [
            [
              'auto.components.settings.BrowserTerminalLinkActionsSetting.requireCtrlClickForFilesLabel',
              'Require Ctrl-click for files',
              { aliases: ['require ctrl-click'] }
            ]
          ],
          t
        ))
  ]
}
