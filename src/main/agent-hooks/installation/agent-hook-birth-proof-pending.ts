let pendingProof: Promise<void> | null = null

/** Set only while a profile created by this launch is still being checked; a hook writer waits for it. */
export function pendingAgentHookBirthProof(): Promise<void> | null {
  return pendingProof
}

export function trackAgentHookBirthProof(proof: Promise<void>): Promise<void> {
  const tracked = proof.finally(() => {
    if (pendingProof === tracked) {
      pendingProof = null
    }
  })
  pendingProof = tracked
  return tracked
}
