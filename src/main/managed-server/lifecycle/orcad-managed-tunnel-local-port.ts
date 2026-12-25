// A saved tunnel port can become unbindable: a Windows excluded port range or another app's listener.
import { moveManagedOrcadLocalPort } from '../../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getOrcadSshDeployment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { reserveLocalForwardPort } from '../../ssh/system-transport/forwarding/system-ssh-forward-port-reservation'
import { notifyManagedOrcadPairingRepaired } from './orcad-managed-pairing-repaired-listener'

// Reservation reports the bind error code as `cause`; Windows excluded ranges answer EACCES.
const UNBINDABLE_LOCAL_PORT_CODES = new Set<unknown>(['EADDRINUSE', 'EACCES'])

// Retry an unbindable desktop-local port without changing the server’s pairing, identity or projects.
export async function buildOnBindableLocalPort<T>(
  userDataPath: string,
  environmentId: string,
  build: () => Promise<T>,
  checkRepair?: () => void
): Promise<T> {
  const savedPort = async () =>
    getOrcadSshDeployment(await resolveEnvironment(userDataPath, environmentId))?.localPort
  const saved = await savedPort()
  try {
    return await build()
  } catch (error) {
    if (saved === undefined) {
      throw error
    }
    // A concurrent build moved this server, superseding or failing ours; build on what it saved.
    if ((await savedPort()) !== saved) {
      return build()
    }
    if (!(error instanceof Error) || !UNBINDABLE_LOCAL_PORT_CODES.has(error.cause)) {
      throw error
    }
    const localPort = await reserveLocalForwardPort(0)
    if ((await savedPort()) !== saved) {
      return build()
    }
    checkRepair?.()
    console.warn(
      `[ssh] Moving the tunnel to this host’s Orca server from local port ${saved} to ${localPort}: ${error.message}`
    )
    await moveManagedOrcadLocalPort(userDataPath, environmentId, localPort)
    checkRepair?.()
    // Like a repair, the rebind retires transports and status owners still dialing the old port.
    await notifyManagedOrcadPairingRepaired(environmentId)
    return build()
  }
}
