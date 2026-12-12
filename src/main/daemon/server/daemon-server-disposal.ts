import { setImmediate as waitForImmediate } from 'node:timers/promises'
import type { DaemonAutomaticWorkGuard } from '../admission/daemon-automatic-work-guard'
import type { HostTerminalPolicy } from '../admission/host-terminal-policy'
import type { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import type { TerminalHistorySeedTransferRegistry } from '../history/seed-transfer/terminal-history-seed-transfer-registry'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { ProviderRelayHost } from '../provider-relay/provider-relay-host'
import type { TerminalHost } from '../terminal-host/terminal-host'
import type { BackgroundTransientFactRelay } from '../transport/stream/daemon-background-transient-facts'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import type { DaemonClientConnections } from './daemon-client-connections'
import type { DaemonPtySpawnPreparations } from './daemon-pty-spawn-preparations'

import { DaemonRequestRouter } from './daemon-request-router'
import { DaemonSessionBackgroundRouting } from './daemon-session-background-routing'
import type { DaemonSessionAttachments } from './daemon-session-attachments'
import type { DaemonServerLifecycle } from './daemon-server-lifecycle'
import type { DaemonTerminalAdmission } from './daemon-terminal-admission'
import type { DaemonHandoverController } from './daemon-handover-requests'

/** A daemon retires only with no in-flight spawn, handover, session, client, or relay. */
export function isDaemonServerIdle(
  admission: Pick<DaemonTerminalAdmission, 'inFlight'>,
  handover: Pick<DaemonHandoverController, 'isExporting' | 'hasInFlightImport'>,
  host: Pick<TerminalHost, 'hasLiveSessions'>,
  endpoint: Pick<DaemonEndpointLifecycle, 'lost'>,
  connections: Pick<DaemonClientConnections, 'transportCount' | 'size'>,
  relays: Pick<ProviderRelayHost, 'idle'>
): boolean {
  const noClients = connections.transportCount === 0 && connections.size === 0
  return (
    admission.inFlight === 0 &&
    !handover.isExporting &&
    !handover.hasInFlightImport &&
    !host.hasLiveSessions() &&
    (endpoint.lost || noClients) &&
    relays.idle()
  )
}

export function createDaemonServerRequestRouter(deps: {
  host: TerminalHost
  connections: DaemonClientConnections
  lifecycle: DaemonServerLifecycle
  admission: DaemonTerminalAdmission
  preparations: DaemonPtySpawnPreparations
  attachments: DaemonSessionAttachments
  historySeedTransfers: TerminalHistorySeedTransferRegistry
  transientFactRelay: BackgroundTransientFactRelay
  streamDataBatcher: DaemonStreamDataBatcher
  ptySpawnHealthCheck: () => Promise<void>
  log: DaemonFileLog
  relays: ProviderRelayHost
}): DaemonRequestRouter {
  return new DaemonRequestRouter({
    ...deps,
    sessionBackgroundRouting: new DaemonSessionBackgroundRouting({
      host: deps.host,
      attachments: deps.attachments,
      transientFactRelay: deps.transientFactRelay,
      streamDataBatcher: deps.streamDataBatcher
    })
  })
}

export function buildDaemonHandoverContext(
  deps: {
    host: TerminalHost
    connections: DaemonClientConnections
    admission: DaemonTerminalAdmission
    relays: ProviderRelayHost
    lifecycle: DaemonServerLifecycle
    log: DaemonFileLog
    endpoint: DaemonEndpointLifecycle
    launchEndpoint: { socketPath: string; tokenPath: string }
  },
  automaticWork: DaemonAutomaticWorkGuard
) {
  return {
    hostHandover: () => deps.host.getHandoverAccess(),
    connections: () => deps.connections,
    admission: () => deps.admission,
    relays: () => deps.relays,
    lifecycle: () => deps.lifecycle,
    log: () => deps.log,
    tokenPath: () => deps.endpoint.tokenPath,
    rebindEndpoint: async (p: { socketPath: string; tokenPath: string; pidPath?: string }) => {
      const { socketPath: previousSocketPath, tokenPath: previousTokenPath } = deps.launchEndpoint
      if (p.socketPath !== previousSocketPath || p.tokenPath !== previousTokenPath) {
        deps.connections.setLaunchEndpointPaths(previousSocketPath, previousTokenPath)
      }
      await deps.lifecycle.rebind(p, (accepted) => deps.connections.accept(accepted))
      if (p.pidPath) {
        await automaticWork.rebindPidPath(p.pidPath)
      }
    }
  }
}

export async function disposeDaemonServerResources(deps: {
  terminalPolicy: HostTerminalPolicy
  endpoint: DaemonEndpointLifecycle
  stopStreamBacklogProbe: () => void
  transientFactRelay: BackgroundTransientFactRelay
  preparations: DaemonPtySpawnPreparations
  host: TerminalHost
  relays: ProviderRelayHost
  log: DaemonFileLog
  streamDataBatcher: DaemonStreamDataBatcher
  historySeedTransfers: TerminalHistorySeedTransferRegistry
  automaticWork: DaemonAutomaticWorkGuard
  connections: DaemonClientConnections
}): Promise<void> {
  deps.terminalPolicy.dispose()
  deps.endpoint.stopOwnershipWatch()
  deps.stopStreamBacklogProbe()
  deps.transientFactRelay.dispose()
  deps.preparations.cancelAll()
  const disposed = await Promise.allSettled([deps.host.dispose(), deps.relays.dispose()])
  const failure = disposed.find((result) => result.status === 'rejected')
  if (failure) {
    const error: unknown = failure.reason
    deps.log.log('shutdown-dispose-failed', {
      error: error instanceof Error ? error.message : String(error)
    })
  }
  deps.streamDataBatcher.clear()
  deps.historySeedTransfers.dispose()
  deps.automaticWork.stop()
  await waitForImmediate()
  deps.connections.dispose()
}
