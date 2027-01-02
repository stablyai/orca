import { isNumberedInput, type InputReply } from '#shared/terminal/input/numbered-input'
import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import { parseDaemonLaunchNoteChange } from '../protocol/daemon-launch-note-protocol'
import { handleDaemonTerminalKill } from './daemon-terminal-kill'
import { answerShutdown, answerShutdownIfIdle } from './daemon-shutdown-requests'
import { handleDaemonFencedTermination } from './daemon-fenced-termination'
import { performance } from 'node:perf_hooks'
import {
  applyPtyOwnerDeviceThemes,
  setPtyOwnerHostColors
} from '../../../shared/terminal/pty/ingress/pty-owner-color-query-colors'
import type { ConnectedDaemonClient, DaemonClientConnections } from './daemon-client-connections'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { DaemonPtySpawnPreparations } from './daemon-pty-spawn-preparations'
import type { DaemonServerLifecycle } from './daemon-server-lifecycle'
import {
  notifyOtherOwnerFocusInvalidated,
  type DaemonSessionAttachments
} from './daemon-session-attachments'
import type { DaemonSessionBackgroundRouting } from './daemon-session-background-routing'
import { recordDaemonStreamBacklogEvent } from '../transport/stream/daemon-stream-backlog-probe'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import type { DaemonTerminalAdmission } from './daemon-terminal-admission'
import { DaemonHealthRequests } from '../health/daemon-health-requests'
import type { TerminalHistorySeedTransferRegistry } from '../history/seed-transfer/terminal-history-seed-transfer-registry'
import type { TerminalHost } from '../terminal-host/terminal-host'
import type { ProviderRelayHost } from '../provider-relay/provider-relay-host'
import { SessionNotFoundError } from '../protocol/daemon-errors'
import { HOST_LOST_EXIT_CAUSE } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type {
  DaemonRequest,
  GetSnapshotRequest,
  WriteRequest
} from '../protocol/daemon-rpc-contract'
import { DaemonProcessInspections } from './daemon-process-inspections'

export type DaemonRequestRouterOptions = {
  host: TerminalHost
  connections: DaemonClientConnections
  lifecycle: DaemonServerLifecycle
  admission: DaemonTerminalAdmission
  preparations: DaemonPtySpawnPreparations
  attachments: DaemonSessionAttachments
  historySeedTransfers: TerminalHistorySeedTransferRegistry
  sessionBackgroundRouting: DaemonSessionBackgroundRouting
  streamDataBatcher: DaemonStreamDataBatcher
  ptySpawnHealthCheck: () => Promise<void>
  log: DaemonFileLog
  relays: ProviderRelayHost
}

export class DaemonRequestRouter {
  private readonly health: DaemonHealthRequests
  private readonly processInspections: DaemonProcessInspections

  constructor(private readonly options: DaemonRequestRouterOptions) {
    this.health = new DaemonHealthRequests(options.ptySpawnHealthCheck, options.log)
    this.processInspections = new DaemonProcessInspections(options.host)
  }

  async route(clientId: string, request: DaemonRequest): Promise<unknown> {
    const client = this.options.connections.get(clientId)
    switch (request.type) {
      case 'probeProviderCwd':
      case 'spawnProvider':
        throw new Error('Provider requests are answered before routing')
      case 'relaySpawn':
      case 'relayAttach':
      case 'relayWrite':
      case 'relayAck':
      case 'relayAcks':
      case 'relayClose':
      case 'relayList':
      case 'relayDetach':
        throw new Error('Relay requests are answered before routing')
      case 'toolRelayFrontOpen':
      case 'toolRelayFrontServe':
      case 'toolRelayFrontRevoke':
        throw new Error('Tool relay front requests are answered before routing')
      case 'canImportHandover':
      case 'exportHandoverState':
      case 'importHandoverState':
      case 'abortHandoverState':
      case 'completeHandoverRetirement':
      case 'rebindEndpoint':
        throw new Error('Handover requests are answered before routing')
      case 'startHistorySeedTransfer':
        if (!client?.authenticatedPairEstablished || client.streamSocket === null) {
          throw new Error('Daemon client connection is incomplete; reconnect')
        }
        return { transferId: this.options.historySeedTransfers.start(clientId, request.payload) }
      case 'appendHistorySeedTransfer':
        this.options.historySeedTransfers.append(
          clientId,
          request.payload.transferId,
          request.payload.index,
          request.payload.data
        )
        return {}
      case 'finishHistorySeedTransfer':
        this.options.historySeedTransfers.finish(clientId, request.payload.transferId)
        return {}
      case 'abortHistorySeedTransfer':
        this.options.historySeedTransfers.abort(clientId, request.payload.transferId)
        return {}
      case 'createOrAttach':
        return this.options.admission.createOrAttach(clientId, request)
      case 'cancelCreateOrAttach':
        return {
          canceled: this.options.preparations.cancel(request.payload.sessionId, {
            clientId,
            ...(typeof request.payload.requestId === 'string'
              ? { requestId: request.payload.requestId }
              : {})
          })
        }
      case 'closeStartupQueryAuthority':
        return {
          appliedSeq: this.options.host.closeStartupQueryAuthority(request.payload.sessionId)
        }
      case 'setColorQueryReplyColors':
        setPtyOwnerHostColors(request.payload.colors)
        applyPtyOwnerDeviceThemes(request.payload)
        return {}
      case 'write':
        return this.write(client, request.payload)
      case 'resize':
        return this.resize(
          client,
          request.payload.sessionId,
          request.payload.cols,
          request.payload.rows,
          request.payload.cell
        )
      case 'pausePty':
        this.options.host.pauseProducer(request.payload.sessionId)
        return {}
      case 'resumePty':
        this.options.host.resumeProducer(request.payload.sessionId)
        return {}
      case 'setSessionBackground':
        return this.options.sessionBackgroundRouting.setBackground(
          request.payload.sessionId,
          request.payload.background === true
        )
      case 'kill':
        if (
          request.payload.expectedIncarnationId !== undefined ||
          request.payload.requireNoAgentOwner !== undefined ||
          request.payload.requireIdle !== undefined ||
          request.payload.requireUnattached !== undefined
        ) {
          return handleDaemonFencedTermination(request.payload, this.options)
        }
        return handleDaemonTerminalKill(clientId, request.payload, this.options)
      case 'signal':
        // applied: delivered or not; daemons from earlier builds answer {} (unknown).
        return {
          applied: await this.options.host.signal(request.payload.sessionId, request.payload.signal)
        }
      case 'detach':
        this.options.attachments.detachSessionForClient(request.payload.sessionId, clientId)
        this.options.log.log('session-detached', { sessionId: request.payload.sessionId })
        return {}
      case 'getCwd':
        return { cwd: await this.options.host.getCwd(request.payload.sessionId) }
      case 'getForegroundProcess':
        return {
          foregroundProcess: this.options.host.getForegroundProcess(request.payload.sessionId)
        }
      case 'inspectProcess':
        return this.processInspections.inspect(client?.controlSocket, request)
      case 'cancelProcessInspection':
        this.processInspections.cancel(client?.controlSocket, request.payload.requestId)
        return {}
      case 'confirmForegroundProcess':
        return {
          foregroundProcess: await this.options.host.confirmForegroundProcess(
            request.payload.sessionId
          )
        }
      case 'confirmShellForeground':
      case 'confirmMouseTrackingStale':
        return { confirmed: await this.options.host[request.type](request.payload.sessionId) }
      case 'setLaunchNote': {
        const change = parseDaemonLaunchNoteChange(request.payload.change)
        if (change) {
          this.options.host.setLaunchNote(request.payload.sessionId, change)
        }
        return {}
      }
      case 'clearScrollback':
        this.options.host.clearScrollback(request.payload.sessionId)
        return {}
      case 'resetInputModes':
        this.options.host.resetInputModes(request.payload.sessionId)
        return {}
      case 'reportFocusLost':
      case 'requestRepaint':
        this.options.host[request.type](request.payload.sessionId)
        if (request.type === 'reportFocusLost') {
          notifyOtherOwnerFocusInvalidated(this.options, clientId, request.payload.sessionId)
        }
        return {}
      case 'listSessions': {
        const ids = request.payload?.sessionIds
        // A malformed target lists everything: a caller filtering the reply still finds its rows.
        const targeted = Array.isArray(ids) && ids.every((id) => typeof id === 'string')
        return {
          sessions: this.options.host.listSessions(targeted ? ids : undefined),
          // Targeted reads ask about named PTYs only; skipping relay counts avoids walking every relay per lookup.
          ...(targeted ? {} : this.options.relays.sessionCounts())
        }
      }
      case 'shutdownIfIdle':
        return answerShutdownIfIdle(this.options, clientId, request.id)
      case 'getSnapshot':
        return this.getSnapshot(request.payload)
      case 'getImages':
        return {
          images: this.options.host.getImages(request.payload.sessionId, request.payload.paintedSeq)
        }
      case 'getSize':
        return { size: this.options.host.getAppliedSize(request.payload.sessionId) }
      case 'takePendingOutput':
        return this.options.host.takePendingOutput(
          request.payload.sessionId,
          request.payload.includeSnapshot === true,
          {
            teardownSnapshot: request.payload.teardownSnapshot === true,
            overflowTail: request.payload.overflowTail === true
          }
        )
      case 'ping':
      case 'systemResolverHealth':
      case 'fullDiskAccessStatus':
      case 'ptySpawnHealth':
      case 'asyncIoHealth':
        return this.health.handle(request)
      case 'shutdown':
        return answerShutdown(this.options, clientId, request.id, request.payload.killSessions)
    }
    throw new Error(`Unknown request type: ${(request as { type: string }).type}`)
  }

  private inputReply(client: ConnectedDaemonClient, sessionId: string): InputReply {
    return (payload) => {
      if (this.options.connections.get(client.clientId) === client) {
        this.options.streamDataBatcher.enqueueControlEvent(client.clientId, sessionId, {
          type: 'event',
          event: 'inputAck',
          sessionId,
          payload
        })
      }
    }
  }

  private writeNumbered(
    client: ConnectedDaemonClient | undefined,
    { sessionId, data, numbered }: WriteRequest['payload']
  ): Record<string, never> {
    if (!client || !numbered || !isNumberedInput(numbered) || typeof data !== 'string') {
      return {}
    }
    const reply = this.inputReply(client, sessionId)
    const written = this.options.host.writeNumbered(sessionId, data, numbered, reply)
    if (written === undefined) {
      this.sendSessionLostEvent(client, sessionId)
      reply({ stream: numbered.stream, shell: numbered.shell, applied: 0, reason: 'closed' })
    } else if (written && data) {
      this.options.attachments.recordInput(sessionId)
    }
    return {}
  }

  private async write(
    client: ConnectedDaemonClient | undefined,
    payload: WriteRequest['payload']
  ): Promise<Record<string, never>> {
    if (payload.numbered !== undefined) {
      return this.writeNumbered(client, payload)
    }
    const { sessionId, data, claimFocus } = payload
    try {
      if (data) {
        this.options.attachments.recordInput(sessionId)
      }
      await this.options.host.write(sessionId, data, claimFocus)
      if (data.includes('\x1b[O')) {
        notifyOtherOwnerFocusInvalidated(this.options, client?.clientId, sessionId)
      }
    } catch (error) {
      if (data) {
        this.options.attachments.clearInput(sessionId)
      }
      if (error instanceof SessionNotFoundError) {
        this.sendSessionLostEvent(client, sessionId)
      }
      throw error
    }
    return {}
  }

  private resize(
    client: ConnectedDaemonClient | undefined,
    sessionId: string,
    cols: number,
    rows: number,
    cell?: PtyCellSize
  ): Record<string, never> {
    try {
      this.options.host.resize(sessionId, cols, rows, cell)
    } catch (error) {
      if (error instanceof SessionNotFoundError) {
        this.sendSessionLostEvent(client, sessionId)
      }
      throw error
    }
    return {}
  }

  private async getSnapshot({ sessionId: id, ...opts }: GetSnapshotRequest['payload']) {
    const startedAt = performance.now()
    const scrollbackRows =
      typeof opts.scrollbackRows === 'number' && Number.isFinite(opts.scrollbackRows)
        ? Math.max(0, Math.min(50_000, Math.floor(opts.scrollbackRows)))
        : undefined
    const snapshot = await this.options.host.getSettledSnapshot(id, { ...opts, scrollbackRows })
    const snapshotMs = performance.now() - startedAt
    if (snapshotMs >= 25) {
      recordDaemonStreamBacklogEvent('slowGetSnapshot', {
        sessionIdSuffix: id.slice(-10),
        snapshotMs: Math.round(snapshotMs)
      })
    }
    return { snapshot }
  }

  /** The client wrote to a session this host no longer has: nobody asked it to stop. */
  private sendSessionLostEvent(client: ConnectedDaemonClient | undefined, sessionId: string): void {
    if (!client?.streamSocket) {
      return
    }
    this.options.streamDataBatcher.enqueueControlEvent(client.clientId, sessionId, {
      type: 'event',
      event: 'exit',
      sessionId,
      payload: { code: -1, cause: HOST_LOST_EXIT_CAUSE }
    })
    this.options.streamDataBatcher.flush(client.clientId)
  }
}
