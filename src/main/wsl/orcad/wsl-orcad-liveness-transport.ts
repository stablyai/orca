/**
 * Liveness reads (identity, watch probe) are background work on a distro last seen running. A
 * stop heard while one runs fences its wsl.exe spawns, so a fallback started after a terminate
 * (an identity read whose loop self-test was cut off) cannot boot the distro again (E9).
 */
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { fenceTransportOnStop, openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'
import { createWslOrcadHostTransport, type WslOrcadHostTransport } from './wsl-orcad-host-transport'
import type { WslOrcadHostTarget } from './wsl-orcad-host-target'

export async function withStopFencedWslLivenessTransport<T>(
  target: WslOrcadHostTarget,
  read: (transport: OrcadHostTransport) => Promise<T>,
  createTransport: (target: WslOrcadHostTarget) => WslOrcadHostTransport = (next) =>
    createWslOrcadHostTransport({ target: next })
): Promise<T> {
  const fence = openWslConnectStopFence(target.distro)
  const transport = createTransport(target)
  try {
    return await read(fenceTransportOnStop(transport, fence))
  } finally {
    fence.dispose()
    // Idle loops end now rather than on their idle timer; a busy one (a held channel) stays.
    transport.dispose()
  }
}
