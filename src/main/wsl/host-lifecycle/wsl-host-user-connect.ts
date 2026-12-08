/**
 * The user's own Connect of a saved WSL host: may boot its distro, and an intent retries or forces
 * an update. "Restart as WSL host" (#43632) first stops a server something other than the WSL host
 * started (usually an SSH host), ending its terminals as Remove does but keeping the host, so the
 * connect that follows starts it as a WSL host.
 */
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostConnectRequest } from './wsl-host-connect-request'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { assertWslHostRunAllowed } from './wsl-host-gate'
import { admitConnectToPendingHost } from './wsl-host-removal'
import { connectAsPairedWslAccount, findPairedWslAccount } from './wsl-host-account-migration'
import {
  WslHostAccountChangedError,
  WslHostPairedAccountMissingError
} from '../orcad/wsl-orcad-account-facts'
import {
  OrcadManagedIdentityError,
  OrcadManagedPairingRejectedError
} from '../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import { OrcadManagedPairingRepairFailedError } from '../../managed-server/lifecycle/orcad-managed-pairing-repair-failure'
import { readWslDistroRegistryId } from '../discovery/wsl-distro-registry-id'
import { saveWslHostConnection } from './wsl-host-connection-record'
import { setWslHostDistroId } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'

export type WslHostUserConnectPort = {
  deps: WslHostServiceDependencies
  connector: WslHostConnector
  /** Hosts whose server is stopping; nothing else reconnects them meanwhile. */
  removing: Set<string>
  parked: Set<string>
}

/**
 * R38: the registry names the host's distro under a GUID other than the one it was added with, so
 * the server its pairing names is gone with the old distro. Unknown either way is not a change.
 */
async function replacedDistroGuid(
  port: WslHostUserConnectPort,
  record: WslHostDeploymentRecord
): Promise<string | null> {
  if (!record.distroId) {
    return null
  }
  const read = port.deps.readDistroId ?? readWslDistroRegistryId
  const current = await read(record.distro).catch(() => null)
  return current && current !== record.distroId ? current : null
}

/** The old distro's pairing failed against the server now there: another key, account or grant. */
function refusedOldPairing(error: unknown): boolean {
  return (
    error instanceof WslHostAccountChangedError ||
    error instanceof OrcadManagedIdentityError ||
    error instanceof OrcadManagedPairingRejectedError ||
    error instanceof OrcadManagedPairingRepairFailedError
  )
}

export async function connectWslHostForUser(
  port: WslHostUserConnectPort,
  record: WslHostDeploymentRecord,
  {
    withdrawPendingRemoval,
    noBoot,
    ...options
  }: WslHostConnectRequest & { withdrawPendingRemoval: boolean }
): Promise<void> {
  const { environmentId, distro } = record
  assertWslHostRunAllowed(port.deps, port.removing, environmentId)
  await admitConnectToPendingHost(port.deps.userDataPath(), record, withdrawPendingRemoval)
  port.connector.forgetPairingFailures?.(environmentId)
  port.parked.delete(environmentId)
  const { intent, pastLiveTerminals } = options
  if (intent !== 'restart-as-wsl-host') {
    const replacedGuid = await replacedDistroGuid(port, record)
    const connect = (signal?: AbortSignal, freshPairing = false) =>
      port.connector.connect(distro, {
        ...(intent ? { intent } : {}),
        ...(pastLiveTerminals ? { pastLiveTerminals } : {}),
        ...(signal ? { signal } : {}),
        ...(noBoot ? { noBoot } : {}),
        ...(freshPairing ? { freshPairing } : {})
      })
    if (replacedGuid) {
      // A restored backup keeps its server and pairing; a fresh distro's new server refuses the old
      // pin. Only then, only for this local host the registry proved replaced, it pairs afresh: the
      // connect still verifies the server behind the bridge is the one the distro's readiness names.
      const connection = await connect().catch((error: unknown) => {
        if (!refusedOldPairing(error)) {
          throw error
        }
        port.connector.forgetPairingFailures?.(environmentId)
        return connect(undefined, true)
      })
      // Saved before the GUID: a crash between them retries the fresh pairing, never the old one.
      await saveWslHostConnection(port.deps, record, { get: () => connection })
      await setWslHostDistroId(port.deps.userDataPath(), environmentId, replacedGuid)
      return
    }
    await connect().catch(async (error: unknown) => {
      // #49180: an unpinned host's paired server may run under another Linux user of the distro.
      const mismatch =
        error instanceof WslHostAccountChangedError || error instanceof OrcadManagedIdentityError
      if (!mismatch || record.linuxUser) {
        throw error
      }
      const found = await findPairedWslAccount(port.deps.userDataPath(), record)
      if (!found) {
        throw new WslHostPairedAccountMissingError(distro)
      }
      port.connector.forgetPairingFailures?.(environmentId)
      await connectAsPairedWslAccount(port.deps.userDataPath(), record, found, connect)
    })
    return
  }
  port.removing.add(environmentId)
  let refused: unknown = null
  try {
    await stopServerForRestart(port.connector, record)
  } catch (error) {
    refused = error
  } finally {
    port.removing.delete(environmentId)
  }
  // The stop closed the bridge even when it refused: reconnect, so the host is never left off.
  if (!refused) {
    await port.connector.connect(distro)
    return
  }
  await port.connector.connect(distro).catch(() => {})
  throw refused
}

async function stopServerForRestart(
  connector: WslHostConnector,
  record: WslHostDeploymentRecord
): Promise<void> {
  const stop = await connector.stopServer(record.distro, record.environmentId)
  if (!stop.stopped) {
    throw new Error(stop.reason)
  }
  // Another Orca still uses it: this desktop only let go, and the same server would come back.
  if (stop.keptForOtherDesktops?.length) {
    throw new Error(
      `Another Orca uses this server (${stop.keptForOtherDesktops.join(', ')}), so it kept ` +
        'running. Close Orca there, then restart it as a WSL host again.'
    )
  }
}
