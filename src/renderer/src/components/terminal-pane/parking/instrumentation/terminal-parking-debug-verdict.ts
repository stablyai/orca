export type TerminalWorktreeParkingDebugVerdict = {
  worktreeId: string
  forceParked: boolean
  hasActivityTerminalPortal: boolean
  hasPendingSpawnWork: boolean
  hiddenSinceMs: number | null
  isVisible: boolean
  ordinaryParkingCovers: boolean
  parkCooldownUntilMs: number | null
  shouldMeasureHiddenWorktree: boolean
}
