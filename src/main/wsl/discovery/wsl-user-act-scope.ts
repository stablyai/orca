import { signalWslDistroLaunched } from './wsl-distro-launch-signal'
import { wslDistroSuspectedStopAt } from './wsl-distro-stop-window'
import { AsyncLocalStorage } from 'node:async_hooks'

// Sentinel for a default-distro user act whose name could not be resolved; isolated to that act.
export const UNRESOLVED_WSL_DEFAULT_ACT_DISTRO = '\u0000unresolved-default'

type UserActScope = {
  parent?: UserActScope
  /** Distros this scope currently authorizes, mapped to the earliest active start time. */
  distros: ReadonlyMap<string, number>
  /** Historical start times inherited across nested scopes (preserves A -> B -> A). */
  starts: ReadonlyMap<string, number>
  /** Distro name (or unresolved sentinel) owned by an unnamed default-distro act. */
  defaultDistro?: string
  revoked: Set<string>
  launched: Set<string>
  signaledLaunch: Set<string>
  active: boolean
}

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
    defaultDistro?: string
    requireLaunch?: boolean
    skipLaunchSignal?: boolean
  } = {}
): Promise<T> {
  const distros = (typeof distro === 'string' || distro === null ? [distro] : distro).filter(
    (candidate): candidate is string => Boolean(candidate)
  )
  if (distros.length === 0) {
    return act()
  }
  const startedAt = performance.now()
  const rawParent = userActScope.getStore()
  const parent = rawParent?.active ? rawParent : undefined
  const scopeStarts = new Map<string, number>(parent?.starts)
  const scopeDistros = new Map<string, number>()
  for (const candidate of distros) {
    const key = distroKey(candidate)
    // Preserve outer start (including across A -> B -> A) so nested acts cannot clear a mid-act stop.
    const since = scopeStarts.get(key) ?? startedAt
    scopeStarts.set(key, since)
    scopeDistros.set(key, since)
  }
  const scope: UserActScope = {
    parent,
    distros: scopeDistros,
    starts: scopeStarts,
    defaultDistro: options.defaultDistro ?? parent?.defaultDistro,
    revoked: new Set(parent?.revoked),
    launched: new Set(),
    signaledLaunch: new Set(),
    active: true
  }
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
            const key = distroKey(settled)
            const since = scopeDistros.get(key) ?? startedAt
            if (options.requireLaunch && !scope.launched.has(key)) {
              continue
            }
            if (scope.revoked.has(key) || wslDistroSuspectedStopAt(settled) >= since) {
              continue
            }
            options.onSettled?.(settled, succeeded ? since : undefined)
            if (!options.skipLaunchSignal && !scope.signaledLaunch.has(key)) {
              signalWslDistroLaunched(settled, true)
            }
          }
        }
      }
    })
  } finally {
    scope.active = false
  }
}

export function activeWslDefaultUserActDistro(): string | undefined {
  const scope = userActScope.getStore()
  return scope?.active ? scope.defaultDistro : undefined
}

export function revokeActiveWslUserAct(distro: string): void {
  const key = distroKey(distro)
  for (let current = userActScope.getStore(); current?.active; current = current.parent) {
    if (current.starts.has(key)) {
      current.revoked.add(key)
    }
  }
}

export function noteActiveWslUserActLaunched(
  distro: string | null | undefined,
  options: { signaled?: boolean } = {}
): void {
  if (!distro) {
    return
  }
  const key = distroKey(distro)
  for (let current = userActScope.getStore(); current?.active; current = current.parent) {
    if (current.distros.has(key)) {
      current.launched.add(key)
      if (options.signaled) {
        current.signaledLaunch.add(key)
      }
    }
  }
}

export function isWslUserActRevokedFor(distro: string | null | undefined): boolean {
  const scope = userActScope.getStore()
  if (!scope?.active) {
    return false
  }
  const target = distro?.trim() || scope.defaultDistro
  if (!target) {
    return false
  }
  const key = distroKey(target)
  const since = scope.distros.get(key)
  return since !== undefined && (scope.revoked.has(key) || wslDistroSuspectedStopAt(key) >= since)
}

export function isWslUserActFor(distro: string): boolean {
  const scope = userActScope.getStore()
  if (!scope?.active) {
    return false
  }
  const key = distroKey(distro)
  const since = scope.distros.get(key)
  return since !== undefined && !scope.revoked.has(key) && wslDistroSuspectedStopAt(key) < since
}

/** Runs `work` outside any user act, so deferred or listener work never inherits one. */
export function outsideWslUserAct<T>(work: () => T): T {
  return userActScope.exit(work)
}
