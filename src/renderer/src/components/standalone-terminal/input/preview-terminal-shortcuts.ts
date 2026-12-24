import { resolveTerminalShortcutAction } from '@/components/terminal-pane/input/keyboard/terminal-shortcut-policy'
import type { MacOptionAsAlt } from '@/components/terminal-pane/input/keyboard/terminal-option-shortcut-policy'
import type { TerminalShortcutAction } from '@/components/terminal-pane/input/keyboard/terminal-shortcut-policy'
import { getLayoutCharacterForCode } from '@/lib/keyboard-layout/layout-base-character'
import type { OptionKeyLocationState } from '@/lib/keyboard-layout/option-key-location-state'
import type { DashboardCardTerminalInput } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { normalizeTerminalShortcutPolicy } from '../../../../../shared/keybindings/effective'
import type {
  KeybindingOverrides,
  TerminalShortcutPolicy
} from '../../../../../shared/keybindings/types'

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
  /** Whether the preview terminal is currently in its alternate screen buffer. */
  isAlternateScreen?: () => boolean
  /** The user's policy for chords shared with shells and TUIs. */
  terminalShortcutPolicy: TerminalShortcutPolicy | null | undefined
}

/** Use pane input policy for preview bytes; return pane actions for caller handling and leave deferred TUI chords to xterm. */
export function resolvePreviewShortcutAction(
  event: KeyboardEvent,
  context: PreviewShortcutContext
): TerminalShortcutAction | null {
  const isMac = context.clientPlatform === 'darwin'
  const hostPlatform = context.terminalInput?.hostPlatform ?? context.clientPlatform
  return resolveTerminalShortcutAction(
    event,
    isMac,
    context.macOptionAsAlt,
    context.optionKeyLocations,
    context.clientPlatform === 'win32',
    context.keybindings,
    // Why: a local ConPTY reads \eb/\ef as Alt+B/F (stray b/f in PSReadLine), so Ctrl/Alt+←/→ defer.
    () => context.terminalInput?.localWindowsConpty === true,
    context.getKittyKeyboardFlags,
    getLayoutCharacterForCode,
    () => context.terminalInput?.windowsShiftEnterEncoding ?? 'alt-enter',
    // Why: byte protocols follow the pty's host, which differs from the client OS on remote runtimes.
    () => hostPlatform === 'win32',
    // Preserve terminal-first tab.close aliases such as Ctrl+W word-kill, matching the pane.
    normalizeTerminalShortcutPolicy(context.terminalShortcutPolicy),
    () => context.terminalInput?.ctrlEnterCsiU === true,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => hostPlatform === 'darwin',
    context.isAlternateScreen
  )
}
