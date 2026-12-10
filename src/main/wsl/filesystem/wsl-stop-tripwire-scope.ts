import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * The stop tripwire of the WSL read a call runs inside, so a Git exec deep in the runner checks it
 * right before it spawns: options are filtered on the way down, async context is not. A read begun
 * before `wsl --terminate` must not start wsl.exe after it, or the exec boots the distro again.
 */
const tripwireScope = new AsyncLocalStorage<() => void>()

/** Runs `work` with `unlessStopped` checked before each WSL exec it starts; nested scopes all count. */
export function withWslStopTripwire<T>(unlessStopped: () => void, work: () => T): T {
  const outer = tripwireScope.getStore()
  const check = outer
    ? () => {
        outer()
        unlessStopped()
      }
    : unlessStopped
  return tripwireScope.run(check, work)
}

/** Throws the enclosing read's stop refusal, if its distro may have stopped since it began. */
export function throwIfWslStopTripped(): void {
  tripwireScope.getStore()?.()
}
