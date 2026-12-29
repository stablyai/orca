import { signalWslDistroLaunched } from './wsl-distro-launch-signal'
import { AsyncLocalStorage } from 'node:async_hooks'

type UserActScope = { distros: ReadonlySet<string>; active: boolean }

// The distro a user act may start; reads and Git it triggers (e.g. a roots rebuild) pass for it alone.
const userActScope = new AsyncLocalStorage<UserActScope>()

function distroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

/**
 * Runs a user act on `distro` (or several, e.g. a mapped drive's and its Git's): gated work inside
 * it may start those distros, and no other. The
 * allowance ends with the act, so timers, listeners or queues created inside it (which keep its
 * async context) never start the distro later, e.g. after the user terminates it. `onSettled`
 * runs while the allowance still holds, whether the act succeeded or threw; it gets the act's start
 * when it succeeded. A request cancelled before admission skips both wake notifications.
 */
export async function runAsWslUserAct<T>(
  distro: string | null | readonly (string | null)[],
  act: () => Promise<T>,
  options: {
    onSettled?: (distro: string, succeededActStartedAt?: number) => void
    didStart?: () => boolean
    preflight?: boolean
  } = {}
): Promise<T> {
  const distros = (typeof distro === 'string' || distro === null ? [distro] : distro).filter(
    (candidate): candidate is string => Boolean(candidate)
  )
  if (distros.length === 0) {
    return act()
  }
  const scope: UserActScope = { distros: new Set(distros.map(distroKey)), active: true }
  const startedAt = performance.now()
  let succeeded = false
  try {
    return await userActScope.run(scope, async () => {
      try {
        const result = await act()
        succeeded = true
        return result
      } finally {
        // A roots check or a cancelled queue entry does not prove the distro started.
        if (!options.preflight && (succeeded || options.didStart?.() !== false)) {
          for (const settled of distros) {
            options.onSettled?.(settled, succeeded ? startedAt : undefined)
            signalWslDistroLaunched(settled, true)
          }
        }
      }
    })
  } finally {
    scope.active = false
  }
}

export function isWslUserActFor(distro: string): boolean {
  const scope = userActScope.getStore()
  return scope?.active === true && scope.distros.has(distroKey(distro))
}

/** Runs `work` outside any user act, so deferred or listener work never inherits one. */
export function outsideWslUserAct<T>(work: () => T): T {
  return userActScope.exit(work)
}
