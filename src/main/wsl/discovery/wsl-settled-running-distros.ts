import {
  readConfirmedRunningWslDistros,
  readWslDistroRunningState,
  wasWslDistroLastSeenRunningSettled,
  type WslRunningDistrosRead
} from './wsl-background-distro-gate'

/**
 * The named distros a settled read confirms. A list can still name a distro a link just died in
 * while WSL stops it; such a distro counts only once the gate's own read, past the stop's window,
 * names it. Outside a stop window this reads nothing more.
 */
export async function settleListedRunningWslDistros(distros: readonly string[]): Promise<string[]> {
  const running = await Promise.all(
    distros.map(
      async (distro) =>
        wasWslDistroLastSeenRunningSettled(distro) ||
        (await readWslDistroRunningState(distro)) === 'running'
    )
  )
  return distros.filter((_, index) => running[index])
}

/** A fresh confirmed running list, with any distro still inside a stop's window read past it. */
export async function readSettledConfirmedRunningWslDistroList(): Promise<WslRunningDistrosRead> {
  const read = await readConfirmedRunningWslDistros()
  return read.status === 'confirmed'
    ? { status: 'confirmed', distros: await settleListedRunningWslDistros(read.distros) }
    : read
}
