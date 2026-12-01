// An in-process caller that may give up on a launch (an automation run whose launch step timed out)
// runs it in this scope. The lowest points every launch reaches read it: spawning a terminal,
// writing a prompt into one, and a chat's opening message or send. So once the caller aborts, no
// path, current or future, starts the agent or hands it the prompt, however it got there.
import { AsyncLocalStorage } from 'node:async_hooks'

type LaunchAbortScope = {
  signal: AbortSignal
  /** Asked at each read; false aborts `signal` (the caller stopped wanting the launch). */
  stillWanted: () => boolean
}

const scope = new AsyncLocalStorage<LaunchAbortScope & { settled: boolean }>()

/** The scope ends when the launch settles, so anything long-lived it started that still carries
 *  the scope (a missed boundary below) stops reading it then. */
export function runInLaunchAbortScope<T>(
  launchScope: LaunchAbortScope,
  launch: () => Promise<T>
): Promise<T> {
  const current = { ...launchScope, settled: false }
  return scope.run(current, launch).finally(() => {
    current.settled = true
  })
}

function ambientSignal(): AbortSignal | undefined {
  const current = scope.getStore()
  if (!current || current.settled) {
    return undefined
  }
  current.stillWanted()
  return current.signal
}

/** The caller's own signal joined with the scope's; undefined when neither exists. */
export function launchAbortSignal(own?: AbortSignal): AbortSignal | undefined {
  const ambient = ambientSignal()
  if (!ambient || ambient === own) {
    return own
  }
  return own ? AbortSignal.any([own, ambient]) : ambient
}

/** True once the launch this runs on behalf of was given up. */
export function launchAborted(): boolean {
  return ambientSignal()?.aborted === true
}

/** Shared work merely started by a launch (a host install other callers also wait on) must not
 *  inherit that launch's abort. */
export function outsideLaunchAbortScope<T>(work: () => T): T {
  return scope.exit(work)
}
