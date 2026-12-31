import type { RetiredHostSurface } from './host-pane-surfaces'

/** What waiting for the pane's terminal came to. */
export type FoundPane =
  | { kind: 'ready'; handle: string }
  /** The host says the pane's process ended; ask it once more before the pane ends too. */
  | { kind: 'retired'; surface: RetiredHostSurface }
  /** The host no longer has the pane. */
  | { kind: 'gone' }
  /** No proof of anything, so the pane must stay and ask again. */
  | { kind: 'unknown' }

export const PANE_POLL_MS = 150
export const PANE_POLL_MAX_MS = 1_000
export const PANE_WAIT_TIMEOUT_MS = 15_000
