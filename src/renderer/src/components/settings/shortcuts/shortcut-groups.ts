import {
  KEYBINDING_DEFINITIONS,
  agentTabActionId
} from '../../../../../shared/keybindings/definitions'
import type {
  KeybindingActionId,
  KeybindingDefinition
} from '../../../../../shared/keybindings/types'
import { normalizeDisabledTuiAgents } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { localizeKeybindingDefinition } from './keybinding-title-copy'

export type ShortcutGroup = {
  /** The group name before localization, so a caller can find a group in any language. */
  key: string
  title: string
  items: KeybindingDefinition[]
}

export const EMPTY_DISABLED_TUI_AGENTS: readonly TuiAgent[] = []

export function disabledAgentTabActionIds(
  disabledTuiAgents: readonly TuiAgent[]
): KeybindingActionId[] {
  return normalizeDisabledTuiAgents(disabledTuiAgents).map((agent) => agentTabActionId(agent))
}

export function groupDefinitions(
  disabledTuiAgents: readonly TuiAgent[],
  additionalDefinitions: readonly KeybindingDefinition[] = [],
  inactiveActionIds: readonly KeybindingActionId[] = []
): ShortcutGroup[] {
  // Hide bindings that cannot fire: disabled agents' launches and inactive actions.
  const hiddenAgentActionIds = new Set<KeybindingActionId>([
    ...disabledAgentTabActionIds(disabledTuiAgents),
    ...inactiveActionIds
  ])
  const groups = new Map<string, KeybindingDefinition[]>()
  for (const definition of [...KEYBINDING_DEFINITIONS, ...additionalDefinitions]) {
    if (hiddenAgentActionIds.has(definition.id)) {
      continue
    }
    const localized = localizeKeybindingDefinition(definition)
    groups.set(definition.group, [...(groups.get(definition.group) ?? []), localized])
  }
  // The key is the definition group itself; the title is whatever this language shows for it.
  return Array.from(groups.entries()).map(([key, items]) => ({
    key,
    title: items[0]?.group ?? key,
    items
  }))
}
