export type HeadlessEmulatorWriteOptions = {
  /** Opt in only for live chunks; seed, hydration and snapshot writes must never reply. */
  forwardQueryReplies?: boolean
  /** Pre-computed partial escape tail for this chunk; reused only when `before` matches current state. */
  preScannedEscapeTail?: { before: string; after: string }
  /** Pre-extracted OSC title from live ingestion; reused only when the chunk has no OSC 7 and ends cleanly. */
  preScannedOscTitle?: { title: string | null; cleanTail: boolean }
}
