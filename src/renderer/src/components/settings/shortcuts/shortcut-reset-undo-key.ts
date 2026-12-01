import type { KeybindingActionId } from '../../../../../shared/keybindings/types'

/** Shared by a shortcut row's Reset and every edit of that action, which retires its Undo. */
export function shortcutResetUndoKey(actionId: KeybindingActionId): string {
  return `shortcut:${actionId}`
}
