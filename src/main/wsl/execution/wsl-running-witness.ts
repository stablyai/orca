/**
 * Live command loops into a distro, as witnesses that it runs. A no-op one answers was executed by
 * the guest after it was sent: the distro ran then, with no list read and no new wsl.exe. A stopped
 * distro has no loop to answer (`wsl --terminate` kills its wsl.exe), and a loop frames output only
 * for the command it just read, so no answer predates the send.
 */
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'

type Witness = () => Promise<boolean>

const witnesses = new Map<string, Set<Witness>>()
let witnessWanted: (distro: string) => boolean = () => false

/** Registers a transport's loops for `distro`; returns the unregister. */
export function registerWslRunningWitness(distro: string, witness: Witness): () => void {
  const key = wslDistroHolderKey(distro)
  const set = witnesses.get(key) ?? new Set<Witness>()
  witnesses.set(key, set)
  set.add(witness)
  return () => {
    set.delete(witness)
    if (set.size === 0 && witnesses.get(key) === set) {
      witnesses.delete(key)
    }
  }
}

/** Whether a live loop into `distro` answered a no-op sent now; false when none could. */
export async function witnessWslDistroRunning(distro: string): Promise<boolean> {
  for (const witness of witnesses.get(wslDistroHolderKey(distro)) ?? []) {
    if (await witness()) {
      return true
    }
  }
  return false
}

/** Who keeps an idle loop alive past its idle timeout: work that would otherwise list instead. */
export function setWslRunningWitnessDemand(wanted: (distro: string) => boolean): void {
  witnessWanted = wanted
}

export function isWslRunningWitnessWanted(distro: string): boolean {
  return witnessWanted(distro)
}
