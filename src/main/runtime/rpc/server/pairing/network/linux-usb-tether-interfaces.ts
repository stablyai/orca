import { readlink } from 'node:fs/promises'
import { basename, posix } from 'node:path'

// rndis_host: Android USB tethering; ipheth: iPhone USB tethering. Only the tethering phone can reach them.
const USB_TETHER_DRIVERS = new Set(['rndis_host', 'ipheth'])

/** Linux adapters driven by a phone's USB tether; empty elsewhere and for any adapter sysfs can't resolve. */
export async function getLinuxUsbTetherInterfaceNames(
  names: readonly string[],
  platform: NodeJS.Platform = process.platform
): Promise<ReadonlySet<string>> {
  if (platform !== 'linux') {
    return new Set()
  }
  const tethers = await Promise.all(
    names.map(async (name) => {
      try {
        const driver = await readlink(posix.join('/sys/class/net', name, 'device', 'driver'))
        return USB_TETHER_DRIVERS.has(basename(driver)) ? name : null
      } catch {
        return null
      }
    })
  )
  return new Set(tethers.filter((name): name is string => name !== null))
}
