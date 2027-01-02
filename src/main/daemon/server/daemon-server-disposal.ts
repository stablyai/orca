import {
  detachSharedRustPtyHostClient,
  getActiveRustPtyHostClient
} from '../../pty/rust-pty-host/pty-backend'
import type { RustPtyHostClient } from '../../pty/rust-pty-host/rust-pty-host-client'
import { releaseHostProcessKillOnCloseJob } from '../../windows/windows-pty-job'
import { detachTerminalHostSessionsForHandover } from '../terminal-host/terminal-host-handover'
import type {
  CompleteHandoverRetirementResult,
  RebindEndpointRequest
} from '../protocol/daemon-handover-protocol'
import type { DaemonHandoverContext } from './daemon-handover-requests'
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
import { errorMessage } from '#shared/errors/error-message'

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
    streamDataBatcher: DaemonStreamDataBatcher
    endpoint: DaemonEndpointLifecycle
    launchEndpoint: { socketPath: string; tokenPath: string; hostTerminalLedgerDir?: string }
  },
  automaticWork: DaemonAutomaticWorkGuard
) {
  return {
    hostHandover: () => {
      const access = deps.host.getHandoverAccess()
      return {
        sessions: access.sessions,
        pendingCreations: access.pendingCreations,
        getKilledTombstoneIds: access.getKilledTombstoneIds,
        addKilledTombstone: access.addKilledTombstone,
        isAutomaticSession: access.isAutomaticSession,
        onAdoptedSessionsAdded: access.onAdoptedSessionsAdded,
        onAdoptedSessionExit: access.onAdoptedSessionExit,
        reportReadinessEvent: access.reportReadinessEvent,
        ledgerDir: deps.launchEndpoint.hostTerminalLedgerDir
      }
    },
    stopHostTerminals: automaticWork.gate.stopHostTerminals,
    connections: () => deps.connections,
    admission: () => deps.admission,
    relays: () => deps.relays,
    lifecycle: () => deps.lifecycle,
    log: () => deps.log,
    tokenPath: () => deps.endpoint.tokenPath,
    notifyRetainedForChats: () => {
      const event = {
        type: 'event' as const,
        event: 'retainedForChats' as const,
        sessionId: '' as const,
        payload: {}
      }
      for (const client of deps.connections.values()) {
        if (client.streamSocket && !client.streamSocket.destroyed) {
          deps.streamDataBatcher.enqueueControlEvent(client.clientId, '', event)
          deps.streamDataBatcher.flush(client.clientId)
        }
      }
    },
    rebindEndpoint: async (p: RebindEndpointRequest['payload']) => {
      const { socketPath: previousSocketPath, tokenPath: previousTokenPath } = deps.launchEndpoint
      if (p.socketPath !== previousSocketPath || p.tokenPath !== previousTokenPath) {
        deps.connections.setLaunchEndpointPaths(previousSocketPath, previousTokenPath)
      }
      const previousVersion = deps.connections.protocolVersion
      deps.connections.protocolVersion = p.protocolVersion ?? previousVersion
      try {
        await deps.lifecycle.rebind(p, (accepted) => deps.connections.accept(accepted))
      } catch (error) {
        deps.connections.protocolVersion = previousVersion
        throw error
      }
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
      error: errorMessage(error)
    })
  }
  deps.streamDataBatcher.clear()
  deps.historySeedTransfers.dispose()
  deps.automaticWork.stop()
  await waitForImmediate()
  deps.connections.dispose()
}

export class DaemonHandoverRetirement {
  private pending: Promise<CompleteHandoverRetirementResult> | null = null
  state: 'open' | 'draining' | 'retired' = 'open'

  commit(
    source: HandoverSource,
    ctx: DaemonHandoverContext,
    reply?: { clientId: string; requestId: string }
  ): Promise<CompleteHandoverRetirementResult> {
    const socket = reply && ctx.connections().get(reply.clientId)?.controlSocket
    if (this.pending) {
      return this.pending
    }

    if (!source && this.state === 'open') {
      return Promise.reject(new Error('No handover in progress'))
    }
    const exportedClient = source?.client
    const retain = (source?.allowActiveRelays || this.state === 'draining') && !ctx.relays().idle()
    this.state = retain ? 'draining' : 'retired'
    // Release Windows KILL_ON_JOB_CLOSE before arming shutdown deadline or awaiting detach so a stall/throw never kills adopted PTYs.
    if (source && !releaseHostProcessKillOnCloseJob()) {
      ctx.lifecycle().protectAdoptedHost(exportedClient?.hostPid ?? null)
      const phase = reply ? 'complete-retirement' : 'abort-after-commit'
      ctx.log().log('handover-windows-job-release-failed', { phase })
    }
    const fence = () => {
      this.state = 'retired'
      const close = ctx.lifecycle().beginOrdinaryShutdownFence()
      // Unlink owned PID/token immediately so staged rebind does not hit EEXIST on Attempt 1.
      ctx.lifecycle().unlinkOwnedArtifacts()
      return close
    }
    const serverClose = retain ? null : fence()
    this.pending = Promise.resolve().then(async (): Promise<CompleteHandoverRetirementResult> => {
      if (source) {
        ctx.stopHostTerminals()
        detachTerminalHostSessionsForHandover(ctx.hostHandover())
        if (exportedClient && getActiveRustPtyHostClient() === exportedClient) {
          await detachSharedRustPtyHostClient().catch(() => {})
        }
        ctx.notifyRetainedForChats?.()
      }
      if (!serverClose && !ctx.relays().idle()) {
        // Losing terminal ownership starts the same idle drain as endpoint replacement.
        ctx.lifecycle().onEndpointOwnershipLost()
        this.pending = null
        return { retiring: false, retainedForChats: true }
      }
      const close = serverClose ?? fence()
      if (reply && socket) {
        ctx.lifecycle().deferRpcShutdownUntilReply(reply.clientId, reply.requestId, socket, close)
      } else {
        ctx.lifecycle().finishRpcShutdownWithoutReply(close)
      }
      return { retiring: true }
    })
    return this.pending
  }
}

type HandoverSource = { client: RustPtyHostClient | null; allowActiveRelays: boolean } | null
