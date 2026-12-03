import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  STATUS_REQUEST_TIMEOUT_MS,
  type RuntimeHostStatusOwner
} from '../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeEnvironmentConnectionPairingKey as getPairingKey } from '../connections/runtime-environment-capability-evidence'
import {
  createRuntimeEnvironmentStatusCheck,
  createRuntimeEnvironmentStatusOwner,
  type RuntimeEnvironmentStatusTransport
} from './runtime-environment-status-owner'
import {
  createTeammateViewStatusProbe,
  setActiveTeammateViewStatusProbe
} from './teammate-view-status-probe'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { isTeammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import type * as Transports from '../connections/runtime-environment-request-connections'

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

  function transportFor(
    environmentId: string,
    pairedConnection: PairedRuntimeConnection,
    establishConnection: boolean
  ): RuntimeEnvironmentStatusTransport {
    return {
      isReady: () => getRemoteRuntimeSharedControlDiagnostics(environmentId)?.state === 'ready',
      request: (signal) =>
        sendRemoteRuntimeSharedControlRequest<RuntimeStatus>(
          environmentId,
          pairedConnection,
          'status.get',
          undefined,
          STATUS_REQUEST_TIMEOUT_MS,
          undefined,
          signal
        ),
      establish: () => {
        if (establishConnection) {
          ensureRemoteRuntimeSharedControlConnection(environmentId, pairedConnection)
          reconnectRemoteRuntimeSharedControlConnection(environmentId)
        }
      },
      pause: () => pauseRemoteRuntimeSharedControlRetry(environmentId),
      noteHostCapabilities: (capabilities) =>
        noteRemoteRuntimeHostCapabilities(environmentId, pairedConnection, capabilities)
    }
  }

  const teammateViewProbe = createTeammateViewStatusProbe({
    checkFor: (userDataPath, environment, pairedConnection) =>
      createRuntimeEnvironmentStatusCheck(
        userDataPath,
        environment,
        transportFor(environment.id, pairedConnection, false)
      ),
    isControlReady: (environmentId) =>
      getRemoteRuntimeSharedControlDiagnostics(environmentId)?.state === 'ready',
    closeConnection: closeRemoteRuntimeRequestConnection
  })
  setActiveTeammateViewStatusProbe(teammateViewProbe)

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
    if (isTeammateViewOwner(selector)) {
      throw new Error(`Teammate view environment cannot own a host status owner: ${selector}`)
    }
    const environment = await resolveEnvironment(userDataPath, selector)
    if (isTeammateViewOwner(environment.id)) {
      throw new Error(`Teammate view environment cannot own a host status owner: ${environment.id}`)
    }
    const pairedConnection = getPreferredPairedRuntimeConnection(environment)
    const key = `${userDataPath}\0${environment.pairingRevision ?? environment.createdAt}\0${getPairingKey(pairedConnection)}`
    let cached = statusOwners.get(environment.id)
    if (!cached || cached.key !== key || cached.owner.read().retired) {
      if (cached) {
        closeRemoteRuntimeRequestConnection(environment.id)
      }
      const owner = createRuntimeEnvironmentStatusOwner(
        userDataPath,
        environment,
        transportFor(environment.id, pairedConnection, true)
      )
      cached = { key, owner }
      statusOwners.set(environment.id, cached)
      if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
        owner.dispose()
      }
    }
    return consume(environment, cached.owner)
  }

  function resetRuntimeEnvironmentStatusOwners(): void {
    for (const id of new Set([...statusOwners.keys(), ...teammateViewProbe.environmentIds()])) {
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

  function retireRuntimeEnvironmentStatusOwner(environmentId: string): void {
    const status = statusOwners.get(environmentId)
    statusOwners.delete(environmentId)
    status?.owner.dispose()
    teammateViewProbe.retire(environmentId)
  }

  return {
    getRuntimeEnvironmentStatusOwner,
    withRuntimeEnvironmentStatusOwner,
    resetRuntimeEnvironmentStatusOwners,
    getRuntimeEnvironmentStatusSnapshot,
    getRuntimeEnvironmentStatusSnapshots,
    getOwnedRuntimeEnvironmentStatusOwner,
    retireRuntimeEnvironmentStatusOwner
  }
}
