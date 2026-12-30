import { signalWslDistroLaunched } from './wsl-distro-launch-signal'
import { wslDistroSuspectedStopAt } from './wsl-distro-stop-window'
import { AsyncLocalStorage } from 'node:async_hooks'

type UserActScope = { distros: ReadonlyMap<string, number>; active: boolean }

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
  const startedAt = performance.now()
  const parent = userActScope.getStore()
  const parentDistros = parent?.active ? parent.distros : undefined
  const scopeDistros = new Map<string, number>()
  for (const candidate of distros) {
    const key = distroKey(candidate)
    // Preserve outer start so nested acts for the same distro cannot clear a mid-act stop signal.
    scopeDistros.set(key, parentDistros?.get(key) ?? startedAt)
  }
  const scope: UserActScope = { distros: scopeDistros, active: true }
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
            const since = scopeDistros.get(distroKey(settled)) ?? startedAt
            if (wslDistroSuspectedStopAt(settled) >= since) {
              continue
            }
            options.onSettled?.(settled, succeeded ? since : undefined)
            signalWslDistroLaunched(settled)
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
  if (!scope?.active) {
    return false
  }
  const key = distroKey(distro)
  const since = scope.distros.get(key)
  return since !== undefined && wslDistroSuspectedStopAt(key) < since
}

/** Runs `work` outside any user act, so deferred or listener work never inherits one. */
export function outsideWslUserAct<T>(work: () => T): T {
  return userActScope.exit(work)
}
