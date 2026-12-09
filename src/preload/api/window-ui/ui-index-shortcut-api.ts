import type { MainKeyInput } from '../../../shared/keybindings/types'

/** Digit jumps and the main-process keys that show and hide their 1-9 hints. */
export type IndexShortcutUiApi = {
  onJumpToWorktreeIndex: (callback: (index: number) => void) => () => void
  onJumpToTabIndex: (callback: (index: number) => void) => () => void
  onMainKeyInput: (callback: (input: MainKeyInput) => void) => () => void
}
