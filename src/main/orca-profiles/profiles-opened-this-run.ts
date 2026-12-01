// Kept free of imports: the eager profile list handler reads it at boot.
const openedThisRun = new Set<string>()

/** An in-process switch calls this for the profile it leaves and the one it opens. */
export function markOrcaProfileOpenedThisRun(profileId: string): void {
  openedThisRun.add(profileId)
}

export function orcaProfilesOpenedThisRun(): string[] {
  return [...openedThisRun]
}
