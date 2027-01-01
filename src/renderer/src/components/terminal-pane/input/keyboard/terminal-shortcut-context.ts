import type {
  KeybindingActionId,
  KeybindingOverrides,
  TerminalShortcutPolicy
} from '#shared/keybindings/types'
import type { OptionKeyLocationState } from '../../../../lib/keyboard-layout/option-key-location-state'
import type { KittyCmdArrowEncoding } from './terminal-command-arrow'
import type { CtrlDeleteEncoding } from './terminal-ctrl-delete'
import type { MacOptionAsAlt } from './terminal-option-shortcut-policy'
import type { WindowsShiftEnterEncoding } from './terminal-windows-shift-enter'

export type TerminalShortcutContext = {
  isMac: boolean
  macOptionAsAlt?: MacOptionAsAlt
  optionKeyLocations?: OptionKeyLocationState
  isWindows?: boolean
  keybindings?: KeybindingOverrides
  // Why: lazy so local ConPTY lookup runs only for Ctrl/Alt+Arrow and Ctrl+Enter.
  isLocalWindowsConptyPane?: () => boolean
  // Why: exact flags distinguish ordinary kitty negotiation from report-all mode.
  getKittyKeyboardFlagsActivePane?: () => number
  // Why: composition is the difference between event.key and the current layout with Option absent.
  layoutCharacterForCode?: (code: string, shifted: boolean) => string | undefined
  // Why: lazy so agent-state lookup for the pane's Windows encoding runs only on Shift+Enter, not every keystroke.
  getWindowsShiftEnterEncoding?: () => WindowsShiftEnterEncoding
  // Why: keybindings follow the client OS, but byte protocols follow the PTY host — they differ for macOS clients on Windows runtimes.
  isWindowsTerminalHost?: () => boolean
  // Why: terminal-first yields editing and TUI chords before xterm encodes them.
  terminalShortcutPolicy?: TerminalShortcutPolicy
  // Why: per-shortcut exceptions still reach Orca bindings under terminal-first.
  terminalFirstShortcutExceptions?: readonly KeybindingActionId[]
  // Why: query-only Droid/Grok consumers need CSI-u even when the live kitty flags remain inactive.
  hasCtrlEnterCsiUAuthority?: () => boolean

  // Terminal previews omit every reader below because their card relays none of these facts.

  // Why: pi arms modifyOtherKeys when its kitty query goes unanswered; see encodeModifyOtherKeysEnter.
  getModifyOtherKeysActivePane?: () => number
  // Why: vim/nano treat ESC d as Escape + d, so a non-agent full-screen app keeps xterm's CSI 3;3~.
  isActivePaneNonAgentFullScreen?: () => boolean
  // Why: cmd.exe echoes \x17 literally and expects \x08 (ConPTY Ctrl+VK_BACK) for Ctrl+Backspace (#40325).
  isWindowsCmdPromptPane?: () => boolean
  // Why: lazy so the pane's agent lookup runs only on Ctrl+Delete.
  getActivePaneCtrlDeleteEncoding?: () => CtrlDeleteEncoding | null
  // Why: lazy so the pane's agent lookup runs only on Cmd+Left/Right under kitty flags.
  getActivePaneKittyCmdArrowEncoding?: () => KittyCmdArrowEncoding | null
}
