import type { Translate } from '../../../i18n/mobile-i18n'
import type { CustomKey } from '../../key-input/terminal-custom-keys'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import type { TerminalToolbarItem } from '../../key-input/terminal-toolbar-items'
import { customKeyBytes, keyName } from './terminal-key-row-entries'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))

/** A toolbar item's row title, and its glyph or bytes when they say more than the name. */
export function terminalToolbarItemName(
  item: TerminalToolbarItem,
  t: Translate,
  customKeys: ReadonlyMap<string, CustomKey>
): { title: string; detail?: string } {
  switch (item.kind) {
    case 'modifier':
      return item.id === 'ctrl'
        ? { title: t('components.terminalToolbarSettings.ctrl', 'Ctrl') }
        : { title: t('components.terminalToolbarSettings.alt', 'Alt') }
    case 'action':
      return {
        title: {
          dpad: t('components.terminalToolbarSettings.dpad', 'D-pad'),
          shortcuts: t('components.terminalToolbarSettings.shortcuts', 'Shortcuts'),
          paste: t('components.terminalToolbarSettings.paste', 'Paste'),
          history: t('components.terminalToolbarSettings.history', 'History')
        }[item.id]
      }
    case 'custom': {
      const key = customKeys.get(item.customId)
      return key ? { title: key.label, detail: customKeyBytes(key) } : { title: item.customId }
    }
    case 'key': {
      const key = BUILT_IN.get(item.id)
      if (!key) {
        return { title: item.id }
      }
      const { title, glyph } = keyName(key)
      return { title, detail: glyph }
    }
  }
}
