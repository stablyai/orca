export type DurableMutationInvocation = {
  identity: {
    callerFingerprint: string
    requestId: string
    method: string
    payloadHash: string
  }
  recordReceipt: (receipt: unknown) => void
  /** Saves what the effect will use on the pending row, before the effect, so recovery reuses it. */
  checkpointReceipt: (checkpoint: unknown) => void
  markWorkerDoneEffectFree: () => void
  markEffectPossible: () => void
  replayedReceipt?: unknown
  /** A restart's pending row's checkpoint: the effect resumes with it rather than minting anew. */
  pendingCheckpoint?: unknown
}
