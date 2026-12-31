/**
 * Orca-owned wsl.exe processes alive in a distro, as witnesses that it runs: a background spawn
 * needs no running list while one lives. A stop kills every wsl.exe in the distro, and each
 * witness's exit notes the stop or ends its witness. Windows QA: owned wsl.exe exit within ~5 ms of
 * a terminate taking effect, while the list drops the distro 55-176 ms after the call, never first.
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

const demandEndListeners = new Map<string, Set<() => void>>()

/** Runs `listener` once no background work on `distro` wants a witness any more. */
export function onWslRunningWitnessDemandEnded(distro: string, listener: () => void): void {
  const key = wslDistroHolderKey(distro)
  const set = demandEndListeners.get(key) ?? new Set<() => void>()
  demandEndListeners.set(key, set)
  set.add(listener)
}

export function endWslRunningWitnessDemand(distro: string): void {
  const key = wslDistroHolderKey(distro)
  const set = demandEndListeners.get(key)
  demandEndListeners.delete(key)
  for (const listener of set ?? []) {
    listener()
  }
}

/**
 * Before trusting a live wsl.exe as proof the distro runs: a stalled main thread (a long sync task,
 * a breakpoint) leaves the exit of one a terminate killed queued. Two turns: one can fall short
 * from a poll-phase callback.
 */
export async function settleQueuedWslExits(): Promise<void> {
  for (let turn = 0; turn < 2; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
