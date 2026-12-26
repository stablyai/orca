export type UiIndexShortcutEventApi = {
  onJumpToWorktreeIndex: (callback: (index: number) => void) => () => void
  onJumpToTabIndex: (callback: (index: number) => void) => () => void
  onJumpToBotIndex: (callback: (index: number) => void) => () => void
}
