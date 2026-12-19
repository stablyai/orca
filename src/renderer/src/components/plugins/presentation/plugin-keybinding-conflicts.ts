import { findKeybindingActionsForBinding } from '../../../../../shared/keybindings/formatting'
import { getKeybindingDefinition } from '../../../../../shared/keybindings/definitions'
import type {
  KeybindingActionId,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'

/** Orca's own shortcuts a plugin binding would replace, by title; inactive actions own no chord.
 *  Includes room-scoped actions because a global plugin chord runs ahead of the room handler. */
export function shadowedKeybindingTitles(
  binding: string,
  platform: NodeJS.Platform,
  overrides?: KeybindingOverrides,
  inactiveActionIds: readonly KeybindingActionId[] = []
): string[] {
  return findKeybindingActionsForBinding(
    binding,
    platform,
    overrides,
    undefined,
    inactiveActionIds
  ).map((actionId) => getKeybindingDefinition(actionId)?.title ?? actionId)
}

/** Chords dispatch would actually run for a plugin command: a saved override replaces the declared ones. */
export function effectivePluginShortcutKeys(
  shortcut: { key: string; actionId?: KeybindingActionId },
  overrides?: KeybindingOverrides
): string[] {
  return effectivePluginCommandShortcutKeys([shortcut.key], shortcut.actionId, overrides)
}

/** Every chord for one command, deduped: a saved override wins even when nothing was declared. */
export function effectivePluginCommandShortcutKeys(
  declaredKeys: readonly string[],
  actionId: KeybindingActionId | undefined,
  overrides?: KeybindingOverrides
): string[] {
  const override = actionId ? overrides?.[actionId] : undefined
  return Array.isArray(override) ? [...new Set(override)] : [...new Set(declaredKeys)]
}

/** Effective chords that replace a built-in shortcut, deduped across a command's declared bindings. */
export function conflictingPluginShortcuts(
  shortcuts: readonly { key: string; command: string; actionId?: KeybindingActionId }[],
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  inactiveActionIds: readonly KeybindingActionId[] = []
): { key: string; command: string; replaced: string[] }[] {
  const seen = new Set<string>()
  const conflicts: { key: string; command: string; replaced: string[] }[] = []
  for (const shortcut of shortcuts) {
    for (const key of effectivePluginShortcutKeys(shortcut, overrides)) {
      const identity = `${shortcut.command}\0${key}`
      if (seen.has(identity)) {
        continue
      }
      seen.add(identity)
      const replaced = shadowedKeybindingTitles(key, platform, overrides, inactiveActionIds)
      if (replaced.length > 0) {
        conflicts.push({ key, command: shortcut.command, replaced })
      }
    }
  }
  return conflicts
}
