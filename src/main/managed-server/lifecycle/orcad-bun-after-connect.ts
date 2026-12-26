import { linuxServerSelection } from '../../bun-runtime/linux-server-selection'
import { BUN_LINUX_SERVER_TARGETS } from '../../orcad/bun-linux-server/bun-linux-server-target'
import type { BunServerHost } from './orcad-bun-background-install'

/** After each connect to a Linux or Mac host: gets the Bun server ready for a later one, or drops this desktop's copies. */
export async function followLinuxServerSelection(host: BunServerHost): Promise<void> {
  // The host's own kind is only known once connected, so a kind that is off is left out there.
  const leaving = BUN_LINUX_SERVER_TARGETS.filter(
    (target) => linuxServerSelection(target) === 'leave'
  )
  if (leaving.length > 0) {
    const { removeAllBunLinuxServers } =
      await import('../../orcad/bun-linux-server/bun-linux-server-delivery')
    await Promise.all(leaving.map(removeAllBunLinuxServers)).catch(() => {})
  }
  if (BUN_LINUX_SERVER_TARGETS.some((target) => linuxServerSelection(target) === 'on')) {
    const { prepareBunServerInBackground } = await import('./orcad-bun-background-install')
    prepareBunServerInBackground(host)
  }
}
