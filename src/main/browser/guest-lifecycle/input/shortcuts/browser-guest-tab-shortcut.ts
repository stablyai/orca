import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import {
  keybindingMatchesAction,
  keybindingRunsInTextField
} from '../../../../../shared/keybindings/matching'
import { keybindingMatchesInput } from '../../../../../shared/keybindings/matching-input'
import { getEffectiveKeybindingsForAction } from '../../../../../shared/keybindings/effective'
import { isOpenInKeybindingActionId } from '../../../../../shared/keybindings/open-in-keybindings'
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

// Why: neither acts on a page (open-markdown has no app-wide owner, rename only renames terminal and
// chat tabs), so claiming them would only take the chord from the page.
const TAB_ACTIONS_WITHOUT_KEYBOARD_OWNER = new Set<KeybindingActionId>([
  'tab.rename',
  'tab.openMarkdown'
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

/** Open in chords exist only as user overrides; the renderer launches only apps still configured. */
export function matchesGuestOpenInChord(
  input: WindowShortcutInput & TextShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined
): boolean {
  return (
    !textInputOwnsComposition(input) &&
    !shortcutProducesText(input, platform) &&
    Object.keys(keybindings ?? {}).some(
      (actionId) =>
        isOpenInKeybindingActionId(actionId) &&
        getEffectiveKeybindingsForAction(actionId, platform, keybindings).some((binding) =>
          keybindingMatchesInput(binding, input, platform)
        )
    )
  )
}
