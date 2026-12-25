// wsl.exe killed while its distro boots makes every call fail at once for 14+ s.
const FAILS_FOR_MS = 20_000
const MAX_DISTROS = 128
/** `inspect`: the drain's 5 s limit killed it. `wait`: a wait for a slow start ended. */
type KilledBy = 'inspect' | 'wait'
const killedByDistro = new Map<string, { by: KilledBy; at: number }>()

const keyOf = (distro: string): string => distro.trim().toLowerCase()

export function noteKilledWslBoot(distro: string, by: KilledBy): void {
  killedByDistro.delete(keyOf(distro))
  killedByDistro.set(keyOf(distro), { by, at: Date.now() })
  if (killedByDistro.size > MAX_DISTROS) {
    killedByDistro.delete(killedByDistro.keys().next().value!)
  }
}

/** The distro ran a command. */
export function noteWslAnswered(distro: string): void {
  killedByDistro.delete(keyOf(distro))
}

/** What killed the distro's boot so lately that a call failing at once is that, not a broken WSL. */
export function recentlyKilledWslBoot(distro: string): KilledBy | null {
  const killed = killedByDistro.get(keyOf(distro))
  return killed && Date.now() - killed.at < FAILS_FOR_MS ? killed.by : null
}
