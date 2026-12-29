/**
 * Distros dropped from the lifetime list after the registry confirmed them unregistered. Until a
 * fresh `wsl --list` (which never boots a distro) lists one again, list reads re-probe at most once
 * a minute, so a re-imported distro comes back without a relaunch.
 */
const RECHECK_INTERVAL_MS = 60_000

const forgotten = new Set<string>()
let lastCheckedAt = 0

const MAX_UNREGISTERED_NAMES = 64
/** The list probe sequence at which each name was confirmed unregistered. */
const unregisteredAt = new Map<string, number>()

const keyOf = (distro: string): string => distro.trim().toLowerCase()

/** The registry just confirmed it gone, so the next recheck waits a full interval. */
export function noteWslDistroForgotten(distro: string, now = Date.now()): void {
  forgotten.add(keyOf(distro))
  lastCheckedAt = now
}

export function noteWslDistroUnregistered(distro: string, probeSequence: number): void {
  const key = keyOf(distro)
  unregisteredAt.delete(key)
  unregisteredAt.set(key, probeSequence)
  for (const oldest of unregisteredAt.keys()) {
    if (unregisteredAt.size <= MAX_UNREGISTERED_NAMES) {
      break
    }
    unregisteredAt.delete(oldest)
  }
}

/** `listed` without the distros confirmed unregistered after that list probe started. */
export function withoutLaterUnregisteredWslDistros(
  listed: readonly string[],
  probeSequence: number
): string[] {
  return listed.filter((distro) => {
    if (probeSequence >= (unregisteredAt.get(keyOf(distro)) ?? 0)) {
      return true
    }
    // It may have been re-imported since, so a recheck has to look.
    noteWslDistroForgotten(distro)
    return false
  })
}

/** True at most once per interval while a forgotten distro may have been re-imported. */
export function takeForgottenWslDistroRecheck(now = Date.now()): boolean {
  if (forgotten.size === 0 || now - lastCheckedAt < RECHECK_INTERVAL_MS) {
    return false
  }
  lastCheckedAt = now
  return true
}

/** A fresh list is the truth: any forgotten distro it names is registered again. */
export function settleForgottenWslDistros(listed: readonly string[]): void {
  for (const distro of listed) {
    forgotten.delete(keyOf(distro))
  }
}
