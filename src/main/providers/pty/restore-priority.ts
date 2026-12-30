// Visible attaches suppress main-start hiding; remember it so failed attaches can hide the PTY again.
export const attachingRendererViewPtys = new Map<string, { views: number; skippedHide: boolean }>()

const waitingRestores = new Map<string, Set<() => void>>()

/** Runs `onShown` when the user opens this terminal while its history still waits; returns the unsubscribe. */
export function onRestoreShown(ptyId: string, onShown: () => void): () => void {
  const waiting = waitingRestores.get(ptyId) ?? new Set()
  waitingRestores.set(ptyId, waiting.add(onShown))
  return () => {
    waiting.delete(onShown)
    if (waiting.size === 0 && waitingRestores.get(ptyId) === waiting) {
      waitingRestores.delete(ptyId)
    }
  }
}

export function prioritizeRestore(ptyId: string): void {
  for (const onShown of waitingRestores.get(ptyId) ?? []) {
    onShown()
  }
}
