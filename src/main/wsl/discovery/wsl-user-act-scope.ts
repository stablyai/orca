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
 * runs while the allowance still holds, whether the act succeeded or threw.
 */
export async function runAsWslUserAct<T>(
  distro: string | null | readonly (string | null)[],
  act: () => Promise<T>,
  options: { onSettled?: (distro: string) => void } = {}
): Promise<T> {
  const distros = (typeof distro === 'string' || distro === null ? [distro] : distro).filter(
    (candidate): candidate is string => Boolean(candidate)
  )
  if (distros.length === 0) {
    return act()
  }
  const scope: UserActScope = { distros: new Set(distros.map(distroKey)), active: true }
  try {
    return await userActScope.run(scope, async () => {
      try {
        return await act()
      } finally {
        for (const settled of distros) {
          options.onSettled?.(settled)
          // A user act may have started the distro (9P or wsl.exe): background holds must end.
          signalWslDistroLaunched(settled)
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
