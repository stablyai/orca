// Share raw PCM chunks so both hosts reserve budgets before wire encoding.
export type DictationCaptureChunk = {
  readonly data: Uint8Array
  // Zero for direct native events; page ring overflow reports lost bytes so it reaches the same connection-slow state as budget refusal.
  readonly droppedBytes: number
}

// Permission/unavailable are device outcomes; bridge refusal rejects with its reason.
export type DictationCaptureOpen =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'permission-denied' | 'unavailable' }

export type DictationCaptureSubscription = { readonly remove: () => void }

// tailLost: the stop's last audio never arrived (a refused stop), so the words may miss their end.
export type DictationCaptureEnd = { readonly tailLost: boolean }

export type DictationCapture = {
  readonly open: () => Promise<DictationCaptureOpen>
  readonly begin: () => boolean
  // End only after delivering the stop reply’s final ring audio; native events already delivered theirs. Never reject from exit cleanup.
  readonly end: () => Promise<DictationCaptureEnd>
  readonly release: () => void
  readonly onChunk: (
    handler: (chunk: DictationCaptureChunk) => void
  ) => DictationCaptureSubscription
  // Notify loss without a reason argument because callers treat every source alike: native began/blocked, page equivalents, or refused reads.
  readonly onInterruption: (handler: () => void) => DictationCaptureSubscription
}

// Short batches bring the host's live text sooner; the chunk send window, not this interval, bounds the bridge slots a slow link holds.
export const DICTATION_CAPTURE_DRAIN_INTERVAL_MS = 150
