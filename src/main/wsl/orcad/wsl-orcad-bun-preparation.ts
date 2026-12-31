import { setTimeout as delay } from 'node:timers/promises'
import { resolveOrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import { followLinuxServerSelection } from '../../managed-server/lifecycle/orcad-bun-after-connect'
import { readWslDistroDriveFreeKb } from '../discovery/wsl-distro-disk-space'
import { withStopFencedWslLivenessTransport } from './liveness/wsl-orcad-liveness-transport'

// Unpacking uses this machine's own CPU and disk, so terminals being restored go first.
const AFTER_CONNECT_MS = 30_000

/** After a connect that serves. Its transport never boots the distro, so a stop meanwhile just ends this. */
export async function followWslServerSelection(
  distro: string,
  environmentId: string
): Promise<void> {
  await delay(AFTER_CONNECT_MS, undefined, { ref: false })
  const target = { kind: 'wsl', id: environmentId, distro, label: distro } as const
  await followLinuxServerSelection({
    environmentId,
    withContext: (run) =>
      withStopFencedWslLivenessTransport<void>(
        target,
        async (transport) => {
          await run(await resolveOrcadRemoteContext(target, transport))
        },
        async () => {}
      ),
    readBackingDiskFreeKb: () => readWslDistroDriveFreeKb(distro)
  })
}
