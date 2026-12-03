let pendingProof: Promise<void> | null = null

/** Set only while a profile created by this launch is still being checked; a hook writer waits for it. */
export function pendingAgentHookBirthProof(): Promise<void> | null {
  return pendingProof
}

export function trackAgentHookBirthProof(proof: Promise<void>): Promise<void> {
  // Never rejects: hook setup waits on this, and a failed record must leave it on the default route.
  const tracked = proof
    .catch((error: unknown) => console.warn('[agent-hooks] new-profile check failed:', error))
    .then(() => {
      if (pendingProof === tracked) {
        pendingProof = null
      }
    })
  pendingProof = tracked
  return tracked
}
