import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import {
  keybindingMatchesAction,
  keybindingRunsInTextField
} from '../../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import type { WindowShortcutInput } from '../../../../../shared/keybindings/window-shortcut-policy'
import {
  shortcutProducesText,
  textInputOwnsComposition,
  type TextShortcutInput
} from '../../../../../shared/keybindings/text-input-shortcut-policy'

// Why: open-markdown has no app-wide owner and rename only renames terminal/chat tabs;
// split-group focus is gated separately by horizontal-split eligibility in shortcut dispatch.
const TAB_ACTIONS_WITHOUT_KEYBOARD_OWNER = new Set<KeybindingActionId>([
  'tab.rename',
  'tab.openMarkdown',
  'tab.focusLeftSplit',
  'tab.focusRightSplit'
])

/** A focused page hands tab chords back to Orca. */
export function matchesGuestTabShortcut(
  input: WindowShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined,
  isMobileEmulatorEnabled: boolean
): boolean {
  return KEYBINDING_DEFINITIONS.some(
    (definition) =>
      definition.scope === 'tabs' &&
      !TAB_ACTIONS_WITHOUT_KEYBOARD_OWNER.has(definition.id) &&
      (definition.id !== 'tab.newSimulator' || isMobileEmulatorEnabled) &&
      keybindingMatchesAction(definition.id, input, platform, keybindings)
  )
}

export const GUEST_WORKTREE_NAVIGATION_ACTIONS = [
  'worktree.navigateUp',
  'worktree.navigateDown'
] as const satisfies readonly KeybindingActionId[]

/** Main cannot see whether the page is editing text, so it takes only the worktree chords Orca's own
 *  fields give up (rebound ones); the page preload claims the default Mod+Shift+Up/Down outside fields. */
export function matchesGuestReboundWorktreeChord(
  input: WindowShortcutInput & TextShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined
): boolean {
  return (
    !textInputOwnsComposition(input) &&
    !shortcutProducesText(input, platform) &&
    GUEST_WORKTREE_NAVIGATION_ACTIONS.some(
      (actionId) =>
        keybindingMatchesAction(actionId, input, platform, keybindings) &&
        keybindingRunsInTextField(actionId, input, platform)
    )
  )
}
