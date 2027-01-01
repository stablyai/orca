/**
 * The user's own Connect of a saved WSL host: may boot its distro, and an intent retries or forces
 * an update. "Restart as WSL host" (#43632) first stops a server something other than the WSL host
 * started (usually an SSH host), ending its terminals as Remove does but keeping the host, so the
 * connect that follows starts it as a WSL host.
 */
import type { WslHostDeploymentRecord } from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostConnectRequest } from './wsl-host-connect-request'
import type { WslHostStatusBoard } from '../wsl-host-status-board'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import { assertWslHostRunAllowed } from '../wsl-host-gate'
import { admitConnectToPendingHost } from '../add-and-remove/wsl-host-removal'
import { connectAsPairedWslAccount, findPairedWslAccount } from './wsl-host-account-migration'
import {
  WslHostAccountChangedError,
  WslHostPairedAccountMissingError
} from '../../orcad/wsl-orcad-account-facts'
import { OrcadManagedIdentityError } from '../../../managed-server/lifecycle/orcad-managed-tunnel-identity'
import type { WslOrcadConnectIntent } from '../../orcad/connection/wsl-orcad-connection-status'
import { isRuntimeEnvironmentManuallyDisconnected } from '../../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { rereadWslDistroRegistryIdShared } from '../../discovery/wsl-distro-registry-id'
import { askAgainAfterSleep } from '../setup-failures/wsl-host-failure-reason'
import { connectReplacedWslDistro, replacedWslDistroGuid } from './wsl-host-replaced-distro-connect'

export type WslHostUserConnectPort = {
  deps: WslHostServiceDependencies
  connector: WslHostConnector
  /** Hosts whose server is stopping; nothing else reconnects them meanwhile. */
  removing: Set<string>
  parked: Set<string>
  board: Pick<WslHostStatusBoard, 'duringUserStart'>
}

/** Only a connect through the service looks for the paired account, so this error isn't its last word. */
export function mayRunAsPairedWslAccount(record: WslHostDeploymentRecord, error: unknown): boolean {
  const mismatch =
    error instanceof WslHostAccountChangedError || error instanceof OrcadManagedIdentityError
  return mismatch && !record.linuxUser
}

export function connectWslHostForUser(
  port: WslHostUserConnectPort,
  record: WslHostDeploymentRecord,
  request: WslHostConnectRequest & { withdrawPendingRemoval: boolean }
): Promise<void> {
  const connect = (): Promise<void> => connectWslHost(port, record, request)
  return request.background || request.noBoot
    ? connect()
    : port.board.duringUserStart(record.environmentId, connect)
}

async function connectWslHost(
  port: WslHostUserConnectPort,
  record: WslHostDeploymentRecord,
  {
    withdrawPendingRemoval,
    noBoot,
    background,
    acceptReplacedDistro,
    ...options
  }: WslHostConnectRequest & { withdrawPendingRemoval: boolean }
): Promise<void> {
  const { environmentId, distro } = record
  assertWslHostRunAllowed(port.deps, port.removing, environmentId)
  await admitConnectToPendingHost(port.deps.userDataPath(), record, withdrawPendingRemoval)
  port.connector.forgetPairingFailures?.(environmentId)
  port.parked.delete(environmentId)
  const { intent, pastLiveTerminals, setAsideLeftovers } = options
  if (intent !== 'restart-as-wsl-host') {
    // Only the user's own click may pair with a replaced distro's server; every other connect
    // (automatic preparation, runtime calls, Add's keep) holds to the pinned check.
    const replacedGuid = acceptReplacedDistro
      ? await replacedWslDistroGuid(port.deps, record)
      : null
    const connect = async (signal?: AbortSignal, more: WslOrcadConnectIntent = {}) => {
      // Read here, past every await above: the user may have disconnected the host meanwhile.
      if (background && isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
        throw new Error(`${distro}'s WSL host was disconnected by the user.`)
      }
      return port.connector.connect(distro, {
        ...(intent ? { intent } : {}),
        ...(pastLiveTerminals ? { pastLiveTerminals } : {}),
        ...(setAsideLeftovers ? { setAsideLeftovers } : {}),
        ...(signal ? { signal } : {}),
        ...(noBoot ? { noBoot } : {}),
        ...(background ? { background } : {}),
        ...(noBoot || background ? {} : { endOnStop: true }),
        ...more
      })
    }
    if (replacedGuid) {
      // Else the server could start with the old distro's id, still cached, and refuse every move.
      await rereadWslDistroRegistryIdShared(distro)
      return connectReplacedWslDistro(port, record, replacedGuid, connect)
    }
    // Only a plain Connect: the others may end terminals or a server, which the user confirmed once.
    const plain = !noBoot && !background && !intent && !pastLiveTerminals && !setAsideLeftovers
    const connecting = plain
      ? askAgainAfterSleep((attempt) => connect(undefined, attempt))
      : connect()
    await connecting.catch(async (error: unknown) => {
      // #49180: an unpinned host's paired server may run under another Linux user of the distro.
      if (!mayRunAsPairedWslAccount(record, error)) {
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
  // Most refusals still closed the bridge: reconnect, so the host is never left off.
  if (!refused) {
    await port.connector.connect(distro, { endOnStop: true })
    return
  }
  await port.connector.connect(distro).catch(() => {})
  throw refused
}

async function stopServerForRestart(
  connector: WslHostConnector,
  record: WslHostDeploymentRecord
): Promise<void> {
  const stop = await connector.stopServer(record.distro, record.environmentId, { toRestart: true })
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
