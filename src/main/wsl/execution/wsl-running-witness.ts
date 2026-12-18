/**
 * Orca-owned wsl.exe processes alive in a distro, as witnesses that it runs: a background spawn
 * needs no running list while one lives. Why that is as strong as the list: a stop kills every
 * wsl.exe in the distro, and each witness's exit is wired to a stop note or ends its witness; a
 * terminate still in progress is listed for seconds anyway (wsl-distro-stop-window).
 */
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'

const witnesses = new Map<string, Set<() => boolean>>()
let witnessWanted: (distro: string) => boolean = () => false

/** `alive`: whether this witness's wsl.exe still runs with its exit wired. Returns the unregister. */
export function registerWslRunningWitness(distro: string, alive: () => boolean): () => void {
  const key = wslDistroHolderKey(distro)
  const set = witnesses.get(key) ?? new Set<() => boolean>()
  witnesses.set(key, set)
  set.add(alive)
  return () => {
    set.delete(alive)
    if (set.size === 0 && witnesses.get(key) === set) {
      witnesses.delete(key)
    }
  }
}

/** A holder this process spawned witnesses until its wsl.exe exits, whatever the code. */
export function witnessWslDistroUntilExit(
  distro: string,
  child: { once(event: 'exit', listener: () => void): unknown },
  running: () => boolean
): void {
  child.once('exit', registerWslRunningWitness(distro, running))
}

export function isWslDistroWitnessedRunning(distro: string): boolean {
  return [...(witnesses.get(wslDistroHolderKey(distro)) ?? [])].some((alive) => alive())
}

/** Who keeps an idle loop alive past its idle timeout: work that would otherwise list instead. */
export function setWslRunningWitnessDemand(wanted: (distro: string) => boolean): void {
  witnessWanted = wanted
}

export function isWslRunningWitnessWanted(distro: string): boolean {
  return witnessWanted(distro)
}
