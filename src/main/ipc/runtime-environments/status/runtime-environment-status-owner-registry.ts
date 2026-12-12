import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  releaseDesktopRoutes,
  routedConnection
} from '../connections/runtime-environment-direct-routes'
import type { RuntimeHostStatusOwner } from '../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeEnvironmentConnectionPairingKey as getPairingKey } from '../connections/runtime-environment-capability-evidence'
import { createRuntimeEnvironmentStatusOwner } from './runtime-environment-status-owner'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import type * as Transports from '../connections/runtime-environment-request-connections'
import { noteRuntimeEnvironmentTransportPublished } from '../connections/runtime-environment-transport-publication'

type RegistryTransports = Pick<
  typeof Transports,
  | 'closeRemoteRuntimeRequestConnection'
  | 'getRemoteRuntimeSharedControlDiagnostics'
  | 'sendRemoteRuntimeSharedControlRequest'
  | 'ensureRemoteRuntimeSharedControlConnection'
  | 'reconnectRemoteRuntimeSharedControlConnection'
  | 'pauseRemoteRuntimeSharedControlRetry'
> & {
  noteRemoteRuntimeHostCapabilities: (
    environmentId: string,
    pairedConnection: PairedRuntimeConnection,
    hostCapabilities: readonly string[] | undefined
  ) => void
}

export function createRuntimeEnvironmentStatusOwnerRegistry({
  closeRemoteRuntimeRequestConnection,
  getRemoteRuntimeSharedControlDiagnostics,
  sendRemoteRuntimeSharedControlRequest,
  ensureRemoteRuntimeSharedControlConnection,
  reconnectRemoteRuntimeSharedControlConnection,
  pauseRemoteRuntimeSharedControlRetry,
  noteRemoteRuntimeHostCapabilities
}: RegistryTransports) {
  const statusOwners = new Map<string, { key: string; owner: RuntimeHostStatusOwner }>()
  async function getRuntimeEnvironmentStatusOwner(
    userDataPath: string,
    selector: string
  ): Promise<RuntimeHostStatusOwner> {
    return withRuntimeEnvironmentStatusOwner(userDataPath, selector, (_environment, owner) => owner)
  }

  /** Owns fresh pairing selection through synchronous status publication. */
  async function withRuntimeEnvironmentStatusOwner<T>(
    userDataPath: string,
    selector: string,
    consume: (environment: KnownRuntimeEnvironment, owner: RuntimeHostStatusOwner) => T
  ): Promise<T> {
    const environment = await resolveEnvironment(userDataPath, selector)
    const key = `${userDataPath}\0${environment.pairingRevision ?? environment.createdAt}\0${getPairingKey(getPreferredPairedRuntimeConnection(environment))}`
    let cached = statusOwners.get(environment.id)
    if (!cached || cached.key !== key || cached.owner.read().retired) {
      if (cached) {
        closeRemoteRuntimeRequestConnection(environment.id)
      }
      const pairedConnection = routedConnection(userDataPath, environment)
      const owner = createRuntimeEnvironmentStatusOwner(userDataPath, environment, {
        isReady: () => getRemoteRuntimeSharedControlDiagnostics(environment.id)?.state === 'ready',
        request: (signal) =>
          sendRemoteRuntimeSharedControlRequest<RuntimeStatus>(
            environment.id,
            pairedConnection,
            'status.get',
            undefined,
            15_000,
            undefined,
            signal
          ),
        establish: () => {
          ensureRemoteRuntimeSharedControlConnection(environment.id, pairedConnection)
          reconnectRemoteRuntimeSharedControlConnection(environment.id)
        },
        pause: () => pauseRemoteRuntimeSharedControlRetry(environment.id),
        noteHostCapabilities: (capabilities) =>
          noteRemoteRuntimeHostCapabilities(environment.id, pairedConnection, capabilities)
      })
      cached = { key, owner }
      statusOwners.set(environment.id, cached)
      noteRuntimeEnvironmentTransportPublished(environment.id)
      if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
        owner.dispose()
      }
    }
    return consume(environment, cached.owner)
  }

  function resetRuntimeEnvironmentStatusOwners(): void {
    for (const id of statusOwners.keys()) {
      closeRemoteRuntimeRequestConnection(id)
    }
  }

  function getRuntimeEnvironmentStatusSnapshot(environmentId: string) {
    return statusOwners.get(environmentId)?.owner.read() ?? null
  }

  function getRuntimeEnvironmentStatusSnapshots() {
    return [...statusOwners.values()].map(({ owner }) => owner.read())
  }

  function getOwnedRuntimeEnvironmentStatusOwner(
    environmentId: string
  ): RuntimeHostStatusOwner | undefined {
    return statusOwners.get(environmentId)?.owner
  }
  function listRuntimeEnvironmentStatusOwnerIds(): Iterable<string> {
    return statusOwners.keys()
  }

  function retireRuntimeEnvironmentStatusOwner(environmentId: string): void {
    const status = statusOwners.get(environmentId)
    statusOwners.delete(environmentId)
    status?.owner.dispose()
    releaseDesktopRoutes(environmentId)
  }

  return {
    getRuntimeEnvironmentStatusOwner,
    withRuntimeEnvironmentStatusOwner,
    resetRuntimeEnvironmentStatusOwners,
    getRuntimeEnvironmentStatusSnapshot,
    getRuntimeEnvironmentStatusSnapshots,
    getOwnedRuntimeEnvironmentStatusOwner,
    listRuntimeEnvironmentStatusOwnerIds,
    retireRuntimeEnvironmentStatusOwner
  }
}
