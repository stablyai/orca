import { setTimeout as delay } from 'node:timers/promises'

// Visible attaches suppress main-start hiding; remember it so failed attaches can hide the PTY again.
export const attachingRendererViewPtys = new Map<string, { views: number; skippedHide: boolean }>()

// A hidden restore gets 5 s and then loses its older rows, so terminals opened one after another share one pause.
const SHOWN_FIRST_MS = 1_000
const NEXT_PAUSE_AFTER_MS = 5_000
let pausedAt = -Infinity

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

/** Holds a hidden terminal's restore while one the user is looking at attaches. */
export async function yieldToShownRestore(ptyId: string): Promise<void> {
  while (attachingRendererViewPtys.size > 0 && !attachingRendererViewPtys.has(ptyId)) {
    const now = performance.now()
    if (now - pausedAt >= NEXT_PAUSE_AFTER_MS) {
      pausedAt = now
    }
    if (now - pausedAt >= SHOWN_FIRST_MS) {
      return
    }
    await delay(5)
  }
}
