import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * The stop tripwire of the WSL read a call runs inside, so a Git exec deep in the runner checks it
 * right before it spawns: options are filtered on the way down, async context is not. A read begun
 * before `wsl --terminate` must not start wsl.exe after it, or the exec boots the distro again.
 */
type TripwireScope = {
  unlessStopped: () => void
  active: boolean
  outer: TripwireScope | undefined
}

const tripwireScope = new AsyncLocalStorage<TripwireScope>()

/**
 * Runs `work` with `unlessStopped` checked before each WSL exec it starts; nested scopes all count.
 * The scope ends when `work` settles: a timer or listener it left behind inherits the context but
 * is no longer part of the read, so it is not refused for the read's distro.
 */
export function withWslStopTripwire<T>(unlessStopped: () => void, work: () => T): T {
  const scope: TripwireScope = { unlessStopped, active: true, outer: tripwireScope.getStore() }
  const end = (): void => {
    scope.active = false
  }
  let result: T
  try {
    result = tripwireScope.run(scope, work)
  } catch (error) {
    end()
    throw error
  }
  if (result instanceof Promise) {
    result.then(end, end)
  } else {
    end()
  }
  return result
}

/** Throws the enclosing reads' stop refusal, if a distro may have stopped since one began. */
export function throwIfWslStopTripped(): void {
  for (let scope = tripwireScope.getStore(); scope; scope = scope.outer) {
    if (scope.active) {
      scope.unlessStopped()
    }
  }
}
