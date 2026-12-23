import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from './terminal-key-definitions'

/** Toolbar items that open or do something rather than send one key. */
export const TERMINAL_TOOLBAR_ACTION_IDS = ['dpad', 'shortcuts', 'paste', 'history'] as const
export type TerminalToolbarActionId = (typeof TERMINAL_TOOLBAR_ACTION_IDS)[number]

/** Sticky modifiers: tap arms the next key, double tap locks, long press opens the shortcuts. */
export const TERMINAL_TOOLBAR_MODIFIER_IDS = ['ctrl', 'alt'] as const
export type TerminalToolbarModifierId = (typeof TERMINAL_TOOLBAR_MODIFIER_IDS)[number]

export const CUSTOM_TOOLBAR_ITEM_PREFIX = 'custom:'

export const DEFAULT_TERMINAL_TOOLBAR_ITEM_IDS: readonly string[] = [
  'ctrl',
  'escape',
  'tab',
  'dpad',
  'shortcuts',
  'paste',
  'history'
]

const FIXED_IDS: ReadonlySet<string> = new Set<string>([
  ...TERMINAL_TOOLBAR_ACTION_IDS,
  ...TERMINAL_TOOLBAR_MODIFIER_IDS,
  ...TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => key.id)
])

export type TerminalToolbarItem =
  | { kind: 'action'; id: TerminalToolbarActionId }
  | { kind: 'modifier'; id: TerminalToolbarModifierId }
  | { kind: 'key'; id: string }
  | { kind: 'custom'; id: string; customId: string }

export function customToolbarItemId(customKeyId: string): string {
  return `${CUSTOM_TOOLBAR_ITEM_PREFIX}${customKeyId}`
}

function isActionId(id: string): id is TerminalToolbarActionId {
  return TERMINAL_TOOLBAR_ACTION_IDS.some((action) => action === id)
}

function isModifierId(id: string): id is TerminalToolbarModifierId {
  return TERMINAL_TOOLBAR_MODIFIER_IDS.some((modifier) => modifier === id)
}

export function terminalToolbarItem(id: string): TerminalToolbarItem | null {
  if (isActionId(id)) {
    return { kind: 'action', id }
  }
  if (isModifierId(id)) {
    return { kind: 'modifier', id }
  }
  if (id.startsWith(CUSTOM_TOOLBAR_ITEM_PREFIX) && id.length > CUSTOM_TOOLBAR_ITEM_PREFIX.length) {
    return { kind: 'custom', id, customId: id.slice(CUSTOM_TOOLBAR_ITEM_PREFIX.length) }
  }
  return FIXED_IDS.has(id) ? { kind: 'key', id } : null
}

/** Known, unique ids in their saved order, or null when nothing usable was saved. */
export function normalizeTerminalToolbarItemIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const seen = new Set<string>()
  const ids: string[] = []
  for (const id of value) {
    if (typeof id === 'string' && !seen.has(id) && terminalToolbarItem(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}

const PINNED_TERMINAL_TOOLBAR_KEY_IDS: ReadonlySet<string> = new Set<string>(['enter'])

/** Keys that have their own fixed spot, so the items row never shows or offers them. */
export const pinnedTerminalToolbarKeyId = (id: string): boolean =>
  PINNED_TERMINAL_TOOLBAR_KEY_IDS.has(id)

/** The toolbar to show: the saved one, minus custom keys that no longer exist. */
export function resolveTerminalToolbarItems(
  saved: readonly string[] | undefined,
  customKeyIds: ReadonlySet<string>
): TerminalToolbarItem[] {
  return (saved ?? DEFAULT_TERMINAL_TOOLBAR_ITEM_IDS).flatMap((id) => {
    const item = terminalToolbarItem(id)
    if (
      !item ||
      pinnedTerminalToolbarKeyId(id) ||
      (item.kind === 'custom' && !customKeyIds.has(item.customId))
    ) {
      return []
    }
    return [item]
  })
}
