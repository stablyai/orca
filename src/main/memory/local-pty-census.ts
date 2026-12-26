let complete = false

/** True once boot hydration listed every local terminal that survived the last run. */
export function isLocalPtyCensusComplete(): boolean {
  return complete
}

export function markLocalPtyCensusComplete(): void {
  complete = true
}
