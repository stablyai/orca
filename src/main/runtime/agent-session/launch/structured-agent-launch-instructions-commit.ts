const pendingInstructionCommits = new WeakMap<object, () => void>()

export type ResolveSessionInstructionsOptions = {
  readOnly?: boolean
  deferCommit?: (commit: () => void) => void
}

/** Attaches a deferred instructions-baseline commit to a composed launch object. */
export function attachStructuredLaunchInstructionsCommit(
  launch: object,
  commit: (() => void) | undefined
): void {
  if (commit) {
    pendingInstructionCommits.set(launch, commit)
  }
}

/** Records the composed launch-instructions baseline once a new child actually spawns. */
export function commitStructuredLaunchInstructions(launch: object, fresh = true): void {
  const commit = pendingInstructionCommits.get(launch)
  if (commit) {
    pendingInstructionCommits.delete(launch)
    if (fresh) {
      commit()
    }
  }
}
