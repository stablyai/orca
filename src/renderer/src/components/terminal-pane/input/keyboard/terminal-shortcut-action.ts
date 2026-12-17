import type { TerminalOptionKittyRelease } from './terminal-option-kitty-release'

/** What a terminal-scope key means to Orca before xterm encodes it. */
export type TerminalShortcutAction =
  | { type: 'copySelection' }
  | { type: 'selectAll' }
  | { type: 'toggleSearch' }
  | { type: 'clearActivePane' }
  | { type: 'focusPane'; direction: 'next' | 'previous' }
  | { type: 'equalizePaneSizes' }
  | { type: 'toggleExpandActivePane' }
  | { type: 'setTitle' }
  | { type: 'clearPaneTitle' }
  | { type: 'copySessionId' }
  | { type: 'togglePromptQueue' }
  | { type: 'closeActivePane' }
  | { type: 'splitActivePane'; direction: 'vertical' | 'horizontal' }
  | { type: 'scrollViewport'; position: 'top' | 'bottom' }
  | {
      type: 'sendInput'
      data: string
      optionKittyRelease?: TerminalOptionKittyRelease
      consumeOptionKeyUp?: boolean
    }
  | { type: 'trackNativeOptionDeadKey' }
  | { type: 'switchInputSource' }
