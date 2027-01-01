/** What a failed setup asks of its distro; neither starts it. */
import { readSettledConfirmedRunningWslDistros } from '../../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import { readWslDistroRegistrations } from '../../discovery/wsl-distro-registry-id'

/** An uninstalled distro's projects don't work online either. Reads the registry only. */
export async function onlyRegistered(keys: ReadonlySet<string>): Promise<ReadonlySet<string>> {
  const registered = await readWslDistroRegistrations().catch(() => null)
  const names = registered && new Set(registered.map(({ distro }) => wslDistroHolderKey(distro)))
  return names ? new Set([...keys].filter((key) => names.has(key))) : keys
}

/** Only a distro confirmed running failed anything: else it was stopped, or WSL hangs. Starts none. */
export async function confirmedRunning(distro: string): Promise<boolean> {
  const read = await readSettledConfirmedRunningWslDistros(distro, performance.now()).catch(
    () => null
  )
  const key = wslDistroHolderKey(distro)
  return (
    read?.status === 'confirmed' && read.distros.some((name) => wslDistroHolderKey(name) === key)
  )
}
