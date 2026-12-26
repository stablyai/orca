// wsl.exe killed while its distro boots makes every call fail at once for 14+ s, on a slow PC longer.
const FAILS_FOR_MS = 60_000
const MAX_DISTROS = 128
const killedByDistro = new Map<string, { byWait: boolean; at: number }>()

const keyOf = (distro: string): string => distro.trim().toLowerCase()

/** `byWait`: by a wait for a slow start or the check after it, not by a launch's first check. */
export function noteKilledWslBoot(distro: string, byWait: boolean): void {
  killedByDistro.delete(keyOf(distro))
  killedByDistro.set(keyOf(distro), { byWait, at: Date.now() })
  if (killedByDistro.size > MAX_DISTROS) {
    killedByDistro.delete(killedByDistro.keys().next().value!)
  }
}

/** The distro ran a command. */
export function noteWslAnswered(distro: string): void {
  killedByDistro.delete(keyOf(distro))
}

/**
 * Whether a call that fails at once would have found WSL still starting, had a wait, or an earlier
 * step of the launch asked for at `askedAt`, not just killed the boot.
 */
export function wslBootKilledForLaunch(distro: string, askedAt = Infinity): boolean {
  const killed = killedByDistro.get(keyOf(distro))
  return (
    killed !== undefined &&
    Date.now() - killed.at < FAILS_FOR_MS &&
    (killed.byWait || killed.at >= askedAt)
  )
}
