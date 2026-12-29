import { deferUntilWslDistroRunning, isWslDistroRunning } from './wsl-background-distro-gate'

/**
 * Does `write` now if the distro runs, else once it does: a saved choice never starts a distro. A
 * list that can't be read counts as stopped. `write` must read the choice itself, so that the last
 * one wins; per distro and `key`, only one write waits. A waiting write runs without another list:
 * a terminal that is just starting its distro may not be listed yet.
 */
export async function writeOnceWslDistroRuns(
  distro: string,
  key: string,
  write: () => Promise<void>
): Promise<void> {
  if (await isWslDistroRunning(distro, { startedAfter: performance.now() })) {
    await write()
    return
  }
  deferUntilWslDistroRunning(distro, key, write)
}
