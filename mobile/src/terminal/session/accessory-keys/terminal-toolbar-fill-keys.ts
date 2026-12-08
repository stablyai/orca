import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import type { TerminalToolbarItem } from '../../key-input/terminal-toolbar-items'
import type { AgentSmartKeySet } from '../../../../../src/shared/terminal/input/agent-smart-keys'
import type { Translate } from '../../../i18n/mobile-i18n'
import { smartKeyWord } from './MobileSessionSmartKeys'
import { TOOLBAR_ITEM_SIZE } from './terminal-toolbar-styles'

// Items sit edge to edge (44 slots); a word item pads its label 8 a side.
const ITEM_GAP = 0
const ITEM_PADDING = 8

const TOOLBAR_KEY_LABELS = new Map(
  TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key.label])
)

// Keys that take spare room on a wide phone, most useful first; each only if it fits whole.
const FILL_KEY_IDS = ['shiftTab', 'arrowUp', 'arrowDown'] as const
const CUSTOM_LABEL_MAX_WIDTH = 120
// A mono 13 pt character is about 7.8 pt wide; an item is never narrower than a round control.
const labelItemWidth = (label: string, maxLabelWidth = Infinity) =>
  Math.max(TOOLBAR_ITEM_SIZE, Math.min(label.length * 7.8, maxLabelWidth) + 2 * ITEM_PADDING) +
  ITEM_GAP

/** About how wide the items lay out at rest, from their labels; icons are round controls. */
export function toolbarItemsWidth(
  items: readonly TerminalToolbarItem[],
  customKeys: ReadonlyMap<string, { label: string }>
): number {
  return items.reduce((sum, item) => {
    switch (item.kind) {
      case 'action':
        return sum + TOOLBAR_ITEM_SIZE + ITEM_GAP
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

// The agent's 16 mark, its 2 pt gap and the divider before it with its 4 pt margins.
const AGENT_GROUP_LEAD = 16 + 2 + 1 + 2 * 4

/** About how wide the agent's keys lay out: a 12 pt word over a 12 pt mono combo, 8 pt padding. */
export function agentKeysWidth(keySet: AgentSmartKeySet, t: Translate): number {
  return keySet.keys.reduce(
    (sum, key) =>
      sum +
      Math.max(
        TOOLBAR_ITEM_SIZE,
        Math.max((key.name ? smartKeyWord(t, key.name).length : 0) * 6.5, key.combo.length * 7.2) +
          2 * 8
      ) +
      2,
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
