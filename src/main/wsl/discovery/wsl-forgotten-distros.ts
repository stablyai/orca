/**
 * Distros dropped from the lifetime list after the registry confirmed them unregistered. Until a
 * fresh `wsl --list` (which never boots a distro) lists one again, list reads re-probe at most once
 * a minute, so a re-imported distro comes back without a relaunch.
 */
const RECHECK_INTERVAL_MS = 60_000

const forgotten = new Set<string>()
let lastCheckedAt = 0

const keyOf = (distro: string): string => distro.trim().toLowerCase()

export function isWslDistroForgotten(distro: string): boolean {
  return forgotten.has(keyOf(distro))
}

/** The registry just confirmed it gone, so the next recheck waits a full interval. */
export function noteWslDistroForgotten(distro: string, now = Date.now()): void {
  forgotten.add(keyOf(distro))
  lastCheckedAt = now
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
