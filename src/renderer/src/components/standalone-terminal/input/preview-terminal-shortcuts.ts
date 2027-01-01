import { resolveTerminalShortcutAction } from '@/components/terminal-pane/input/keyboard/terminal-shortcut-policy'
import type { MacOptionAsAlt } from '@/components/terminal-pane/input/keyboard/terminal-option-shortcut-policy'
import type { TerminalShortcutAction } from '@/components/terminal-pane/input/keyboard/terminal-shortcut-policy'
import { getLayoutCharacterForCode } from '@/lib/keyboard-layout/layout-base-character'
import type { OptionKeyLocationState } from '@/lib/keyboard-layout/option-key-location-state'
import type { DashboardCardTerminalInput } from '#shared/agent-status/presentation/dashboard-snapshot'
import { normalizeTerminalShortcutPolicy } from '#shared/keybindings/effective'
import type {
  KeybindingActionId,
  KeybindingOverrides,
  TerminalShortcutPolicy
} from '#shared/keybindings/types'

export type PreviewShortcutContext = {
  clientPlatform: NodeJS.Platform
  macOptionAsAlt: MacOptionAsAlt
  /** Location of the physically held Option key (character keys report their own). */
  optionKeyLocations: OptionKeyLocationState
  keybindings: KeybindingOverrides | undefined
  /** Host-input facts relayed with the card; null falls back to client-OS routing. */
  terminalInput: DashboardCardTerminalInput | null
  /** Live kitty-protocol flags mirrored from this pty's output. */
  getKittyKeyboardFlags: () => number
  /** The user's policy for chords shared with shells and TUIs. */
  terminalShortcutPolicy: TerminalShortcutPolicy | null | undefined
  /** Actions Orca still handles while a terminal has focus under terminal-first. */
  terminalFirstShortcutExceptions: readonly KeybindingActionId[] | null | undefined
}

/** Use pane input policy for preview bytes; return pane actions for caller handling and leave deferred TUI chords to xterm. */
export function resolvePreviewShortcutAction(
  event: KeyboardEvent,
  context: PreviewShortcutContext
): TerminalShortcutAction | null {
  const isMac = context.clientPlatform === 'darwin'
  const hostPlatform = context.terminalInput?.hostPlatform ?? context.clientPlatform
  return resolveTerminalShortcutAction(event, {
    isMac,
    macOptionAsAlt: context.macOptionAsAlt,
    optionKeyLocations: context.optionKeyLocations,
    isWindows: context.clientPlatform === 'win32',
    keybindings: context.keybindings,
    // Why: a local ConPTY reads \eb/\ef as Alt+B/F (stray b/f in PSReadLine), so Ctrl/Alt+←/→ defer.
    isLocalWindowsConptyPane: () => context.terminalInput?.localWindowsConpty === true,
    getKittyKeyboardFlagsActivePane: context.getKittyKeyboardFlags,
    layoutCharacterForCode: getLayoutCharacterForCode,
    getWindowsShiftEnterEncoding: () =>
      context.terminalInput?.windowsShiftEnterEncoding ?? 'alt-enter',
    // Why: byte protocols follow the pty's host, which differs from the client OS on remote runtimes.
    isWindowsTerminalHost: () => hostPlatform === 'win32',
    // Preserve terminal-first tab.close aliases such as Ctrl+W word-kill, matching the pane.
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(context.terminalShortcutPolicy),
    terminalFirstShortcutExceptions: context.terminalFirstShortcutExceptions ?? undefined,
    hasCtrlEnterCsiUAuthority: () => context.terminalInput?.ctrlEnterCsiU === true
  })
}
