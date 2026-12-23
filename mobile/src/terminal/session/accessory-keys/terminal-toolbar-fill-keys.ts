import { COMPOSER_CONTROL_SIZE } from '../../../components/composer-input/composer-input-styles'
import { spacing } from '../../../theme/mobile-theme'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import type { TerminalToolbarItem } from '../../key-input/terminal-toolbar-items'
import type { AgentSmartKeySet } from '../../../../../src/shared/terminal/input/agent-smart-keys'
import type { Translate } from '../../../i18n/mobile-i18n'
import { smartKeyWord } from './MobileSessionSmartKeys'

const TOOLBAR_KEY_LABELS = new Map(
  TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key.label])
)

// Keys that take spare room on a wide phone, most useful first; each only if it fits whole.
const FILL_KEY_IDS = ['shiftTab', 'arrowUp', 'arrowDown'] as const
const CUSTOM_LABEL_MAX_WIDTH = 120
// A mono 15 pt character is about 9 pt wide; an item is never narrower than a round control.
const labelItemWidth = (label: string, maxLabelWidth = Infinity) =>
  Math.max(COMPOSER_CONTROL_SIZE, Math.min(label.length * 9, maxLabelWidth) + 2 * spacing.xsm) +
  spacing.xxs

/** About how wide the items lay out at rest, from their labels; icons are round controls. */
export function toolbarItemsWidth(
  items: readonly TerminalToolbarItem[],
  customKeys: ReadonlyMap<string, { label: string }>
): number {
  return items.reduce((sum, item) => {
    switch (item.kind) {
      case 'action':
        return sum + COMPOSER_CONTROL_SIZE + spacing.xxs
      case 'modifier':
        return sum + labelItemWidth(item.id === 'ctrl' ? 'Ctrl' : 'Alt')
      case 'key':
        return sum + labelItemWidth(TOOLBAR_KEY_LABELS.get(item.id) ?? '')
      case 'custom':
        return (
          sum + labelItemWidth(customKeys.get(item.customId)?.label ?? '', CUSTOM_LABEL_MAX_WIDTH)
        )
    }
  }, 0)
}

// The agent's mark, its gap and the divider before it.
const AGENT_GROUP_LEAD = 13 + spacing.xxs + 1 + 2 * spacing.xs

/** About how wide the agent's keys lay out: a 12 pt word over a 10 pt mono combo, 8 pt padding. */
export function agentKeysWidth(keySet: AgentSmartKeySet, t: Translate): number {
  return keySet.keys.reduce(
    (sum, key) =>
      sum +
      Math.max(
        COMPOSER_CONTROL_SIZE,
        Math.max((key.name ? smartKeyWord(t, key.name).length : 0) * 6.5, key.combo.length * 6) +
          2 * spacing.sm
      ) +
      spacing.xxs,
    AGENT_GROUP_LEAD
  )
}

/** The keys the spare `room` can hold, skipping any already on the toolbar. */
export function toolbarFillKeyIds(room: number, shown: ReadonlySet<string>): string[] {
  const ids: string[] = []
  let left = room
  for (const id of FILL_KEY_IDS) {
    const width = labelItemWidth(TOOLBAR_KEY_LABELS.get(id) ?? '')
    if (!shown.has(id) && width <= left) {
      ids.push(id)
      left -= width
    }
  }
  return ids
}

/** The pinned Enter's width, reserved outside the items' room so it never scrolls away. */
export const pinnedEnterWidth = () => labelItemWidth(TOOLBAR_KEY_LABELS.get('enter') ?? '')
