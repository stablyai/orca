import { linuxServerSelection } from '../../bun-runtime/linux-server-selection'
import type { BunServerHost } from './orcad-bun-background-install'

/** After each connect to a Linux host: gets the Bun server ready for a later one, or drops this desktop's copies. */
export async function followLinuxServerSelection(host: BunServerHost): Promise<void> {
  const selection = linuxServerSelection()
  if (selection === 'leave') {
    const { removeAllBunLinuxServers } =
      await import('../../orcad/bun-linux-server/bun-linux-server-delivery')
    await removeAllBunLinuxServers().catch(() => {})
  }
  if (selection === 'on') {
    const { prepareBunServerInBackground } = await import('./orcad-bun-background-install')
    prepareBunServerInBackground(host)
  }
}
