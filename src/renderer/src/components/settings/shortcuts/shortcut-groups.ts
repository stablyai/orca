import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import type {
  KeybindingActionId,
  KeybindingDefinition
} from '../../../../../shared/keybindings/types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { localizeKeybindingDefinition } from './keybinding-title-copy'

export type ShortcutGroup = {
  title: string
  items: KeybindingDefinition[]
}

export const EMPTY_DISABLED_TUI_AGENTS: readonly TuiAgent[] = []

export function groupDefinitions(
  additionalDefinitions: readonly KeybindingDefinition[] = [],
  inactiveActionIds: readonly KeybindingActionId[] = []
): ShortcutGroup[] {
  // Hide bindings that cannot fire: disabled agents, an absent board, inactive floating actions.
  const hiddenActionIds = new Set<KeybindingActionId>(inactiveActionIds)
  const groups = new Map<string, KeybindingDefinition[]>()
  for (const definition of [...KEYBINDING_DEFINITIONS, ...additionalDefinitions]) {
    if (hiddenActionIds.has(definition.id)) {
      continue
    }
    const localized = localizeKeybindingDefinition(definition)
    groups.set(localized.group, [...(groups.get(localized.group) ?? []), localized])
  }
  return Array.from(groups.entries()).map(([title, items]) => ({ title, items }))
}
