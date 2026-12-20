const LAUNCH_INSTRUCTIONS_COMMIT = Symbol('structuredLaunchInstructionsCommit')

type LaunchInstructionsHandle = { run: ((fresh: boolean) => void) | null }

function isLaunchInstructionsHandle(value: unknown): value is LaunchInstructionsHandle {
  return typeof value === 'object' && value !== null && 'run' in value
}

export type ResolveSessionInstructionsOptions = {
  readOnly?: boolean
  deferCommit?: (commit: (fresh: boolean) => void) => void
}

/** Attaches a shared once-only instructions-baseline handle as an own enumerable symbol property. */
export function attachStructuredLaunchInstructionsCommit(
  launch: object,
  commit: ((fresh: boolean) => void) | undefined
): void {
  if (commit) {
    Object.defineProperty(launch, LAUNCH_INSTRUCTIONS_COMMIT, {
      value: { run: commit } satisfies LaunchInstructionsHandle,
      enumerable: true,
      configurable: true
    })
  }
}

/** Records the composed launch-instructions baseline once a child spawns or reattaches. */
export function commitStructuredLaunchInstructions(launch: object, fresh = true): void {
  const handle = Reflect.get(launch, LAUNCH_INSTRUCTIONS_COMMIT)
  if (!isLaunchInstructionsHandle(handle) || !handle.run) {
    return
  }
  const commit = handle.run
  handle.run = null
  commit(fresh)
}
