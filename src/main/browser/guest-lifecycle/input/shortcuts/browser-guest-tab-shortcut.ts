import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import {
  keybindingMatchesAction,
  keybindingRunsInTextField
} from '../../../../../shared/keybindings/matching'
import { hasModifier } from '../../../../../shared/keybindings/parser'
import type {
  KeybindingActionId,
  KeybindingOverrides
} from '../../../../../shared/keybindings/types'
import type { WindowShortcutInput } from '../../../../../shared/keybindings/window-shortcut-policy'
import {
  nativeChatPromptClaimsShortcut,
  shortcutProducesText,
  textInputOwnsComposition,
  type TextShortcutInput
} from '../../../../../shared/keybindings/text-input-shortcut-policy'

// Why: rename/openMarkdown have no page owner, and tabGroup.toggleMaximize uses its own guarded forwarder.
const TAB_ACTIONS_WITHOUT_GENERIC_GUEST_FORWARD = new Set<KeybindingActionId>([
  'tab.rename',
  'tab.openMarkdown',
  'tabGroup.toggleMaximize'
])

/** A focused page hands tab chords back to Orca. */
export function matchesGuestTabShortcut(
  input: WindowShortcutInput & TextShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined,
  isMobileEmulatorEnabled: boolean
): boolean {
  if (textInputOwnsComposition(input)) {
    return false
  }
  return KEYBINDING_DEFINITIONS.some(
    (definition) =>
      definition.scope === 'tabs' &&
      !TAB_ACTIONS_WITHOUT_GENERIC_GUEST_FORWARD.has(definition.id) &&
      (definition.id !== 'tab.newSimulator' || isMobileEmulatorEnabled) &&
      keybindingMatchesAction(definition.id, input, platform, keybindings)
  )
}

/** Dedicated guard for tabGroup.toggleMaximize so AltGr, composition, and Option-produced text stay on the page. */
export function matchesGuestTabGroupMaximizeShortcut(
  input: WindowShortcutInput & TextShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined
): boolean {
  const mayBeAltGraph =
    platform !== 'darwin' && hasModifier(input, 'control') && hasModifier(input, 'alt')
  return (
    !mayBeAltGraph &&
    !textInputOwnsComposition(input) &&
    !shortcutProducesText(input, platform) &&
    keybindingMatchesAction('tabGroup.toggleMaximize', input, platform, keybindings)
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

const RIGHT_SIDEBAR_PANEL_ACTIONS: readonly KeybindingActionId[] = [
  'sidebar.explorer.toggle',
  'sidebar.search.toggle',
  'sidebar.sourceControl.toggle',
  'sidebar.checks.toggle',
  'sidebar.ports.toggle'
]

/** A guest without browser chrome has no panels of its own, so non-text chords open Orca's. */
export function matchesGuestRightSidebarPanelShortcut(
  input: WindowShortcutInput & TextShortcutInput,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides | undefined
): boolean {
  return (
    !textInputOwnsComposition(input) &&
    RIGHT_SIDEBAR_PANEL_ACTIONS.some(
      (id) =>
        keybindingMatchesAction(id, input, platform, keybindings) &&
        !nativeChatPromptClaimsShortcut(input, platform, id)
    )
  )
}
