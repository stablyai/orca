import { performance } from 'node:perf_hooks'
import type { BackgroundTransientFactRelay } from '../transport/stream/daemon-background-transient-facts'
import type { DaemonClientConnections } from './daemon-client-connections'
import type { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import { DAEMON_ENDPOINT_LOST_MESSAGE } from '../endpoint/publication/daemon-endpoint-ownership'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import type {
  DaemonPtySpawnPreparations,
  PendingPtySpawnPreparation
} from './daemon-pty-spawn-preparations'
import type { DaemonSessionAttachments } from './daemon-session-attachments'
import { recordDaemonStreamBacklogEvent } from '../transport/stream/daemon-stream-backlog-probe'
import type { DaemonStreamDataBatcher } from '../transport/stream/daemon-stream-data-batcher'
import type { TerminalHistorySeedTransferRegistry } from '../history/seed-transfer/terminal-history-seed-transfer-registry'
import type {
  CreateOrAttachOptions,
  CreateOrAttachResult
} from '../terminal-host/terminal-host-create-contract'
import type { TerminalHost } from '../terminal-host/terminal-host'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { isSpawnIntent } from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import '../../../shared/terminal/pty/ingress/pty-startup-ingress'
import { parsePtyStartupIngressIntent } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-intent'
import {
  isAgentSessionExecutionClaim,
  isAgentSessionSurfaceBinding
} from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'
import type { HostTerminalUsage } from '../../../shared/terminal/runtime-policy/terminal-limit-policy'
import { TerminalAttachCanceledError } from '../protocol/daemon-errors'
import { sessionExitCauseLogFields } from '../observability/session-exit-log-fields'
import { parsePtyProgramLaunch } from '../../../shared/terminal/pty/launch/pty-program-launch'

type CreateOrAttachRequest = Extract<DaemonRequest, { type: 'createOrAttach' }>

const MAX_SPAWN_ADMISSION_WINDOW_MS = 12_000

// Leave time for the paced spawn to finish before caller cancellation (15 seconds on remote clients).
function resolveSpawnAdmissionDeadline(cancelAfterMs: unknown): number {
  const windowMs =
    Number.isSafeInteger(cancelAfterMs) && Number(cancelAfterMs) > 0
      ? Math.min(Number(cancelAfterMs) / 2, MAX_SPAWN_ADMISSION_WINDOW_MS)
      : MAX_SPAWN_ADMISSION_WINDOW_MS
  return Date.now() + windowMs
}

type DaemonTerminalAdmissionOptions = {
  host: TerminalHost
  connections: DaemonClientConnections
  endpoint: DaemonEndpointLifecycle
  preparations: DaemonPtySpawnPreparations
  attachments: DaemonSessionAttachments
  historySeedTransfers: TerminalHistorySeedTransferRegistry
  transientFactRelay: BackgroundTransientFactRelay
  streamDataBatcher: DaemonStreamDataBatcher
  log: DaemonFileLog
  isAcceptingWork: () => boolean
  requestEndpointRetirement: () => void
  reevaluateIdleShutdown: () => void
  hostTerminalUsage: () => HostTerminalUsage
}

export class DaemonTerminalAdmission {
  private static readonly INTERACTIVE_OUTPUT_WINDOW_MS = 100
  private static readonly INTERACTIVE_OUTPUT_MAX_CHARS = 1024
  private createOrAttachInFlight = 0

  constructor(private readonly options: DaemonTerminalAdmissionOptions) {}

  get inFlight(): number {
    return this.createOrAttachInFlight
  }

  async createOrAttach(clientId: string, request: CreateOrAttachRequest): Promise<unknown> {
    const client = this.options.connections.get(clientId)
    if (!this.options.isAcceptingWork()) {
      throw new Error('Daemon temporarily unavailable; reconnect')
    }
    if (!client?.authenticatedPairEstablished || client.streamSocket === null) {
      throw new Error('Daemon client connection is incomplete; reconnect')
    }
    const payload = request.payload
    const attachOnly = payload.attachOnly === true
    const program =
      payload.program === undefined || attachOnly ? null : parsePtyProgramLaunch(payload.program)
    // A malformed program, or one mixed with shell inputs, never falls back to a shell.
    const mixesShellInputs =
      Boolean(payload.command) ||
      payload.historySeed !== undefined ||
      payload.historySeedTransferId !== undefined ||
      payload.agentSessionEnsure !== undefined
    if (payload.program !== undefined && !attachOnly && (!program || mixesShellInputs)) {
      throw new Error('Invalid program spawn')
    }
    if (!attachOnly && this.options.endpoint.hasLostOwnership()) {
      this.options.requestEndpointRetirement()
      throw new Error(DAEMON_ENDPOINT_LOST_MESSAGE)
    }
    this.createOrAttachInFlight++
    let routedSessionId = payload.sessionId
    let result: CreateOrAttachResult
    let spawnPreparation: PendingPtySpawnPreparation | null = null
    try {
      if (
        payload.agentSessionEnsure !== undefined &&
        (!isAgentSessionExecutionClaim(payload.agentSessionEnsure.claim) ||
          !isAgentSessionSurfaceBinding(payload.agentSessionEnsure.surface))
      ) {
        throw new Error('agent_session_identity_required')
      }
      spawnPreparation = this.options.preparations.register(
        payload.sessionId,
        clientId,
        request.id,
        payload.cancelAfterMs
      )
      if (!attachOnly) {
        await this.options.preparations.prepareUnlessCanceled(payload.sessionId, spawnPreparation)
      }
      if (payload.historySeed !== undefined && payload.historySeedTransferId !== undefined) {
        throw new Error('Multiple terminal history seed sources')
      }
      const historySeedChunks =
        payload.historySeedTransferId !== undefined
          ? this.options.historySeedTransfers.take(clientId, payload.historySeedTransferId)
          : payload.historySeed !== undefined
            ? [payload.historySeed]
            : undefined
      result = await this.options.host.createOrAttach({
        sessionId: payload.sessionId,
        cols: payload.cols,
        rows: payload.rows,
        cwd: payload.cwd,
        env: payload.env,
        envToDelete: payload.envToDelete,
        command: payload.command,
        ...(program ? { program } : {}),
        ...(typeof payload.startupNotice === 'string'
          ? { startupNotice: payload.startupNotice }
          : {}),
        startupCommandDelivery: payload.startupCommandDelivery,
        ...(attachOnly ? { attachOnly: true } : {}),
        ...(isTuiAgent(payload.launchAgent) ? { launchAgent: payload.launchAgent } : {}),
        shellOverride: payload.shellOverride,
        terminalShellArgs: payload.terminalShellArgs,
        terminalWindowsWslDistro: payload.terminalWindowsWslDistro,
        terminalWindowsPowerShellImplementation: payload.terminalWindowsPowerShellImplementation,
        shellReadySupported: payload.shellReadySupported,
        historySeedChunks,
        startupIngress: parsePtyStartupIngressIntent(payload.startupIngress),
        ...(payload.shellReadyTimeoutMs !== undefined
          ? { shellReadyTimeoutMs: payload.shellReadyTimeoutMs }
          : {}),
        ...(payload.agentSessionEnsure ? { agentSessionEnsure: payload.agentSessionEnsure } : {}),
        spawnAdmission: {
          clientId,
          declaredIntent: isSpawnIntent(payload.spawnIntent) ? payload.spawnIntent : null,
          deadlineAt: resolveSpawnAdmissionDeadline(payload.cancelAfterMs)
        },
        isCanceled: () => spawnPreparation?.canceled === true,
        cancelSignal: spawnPreparation.controller.signal,
        ...(program
          ? {
              onProgramDispatched: () => {
                if (spawnPreparation) {
                  spawnPreparation.programDispatched = true
                }
              }
            }
          : {}),
        onSessionResolved: (sessionId) => {
          routedSessionId = sessionId
        },
        streamClient: this.createStreamClient(clientId, () => routedSessionId)
      })
    } finally {
      if (spawnPreparation) {
        this.options.preparations.finish(payload.sessionId, spawnPreparation)
      }
      this.createOrAttachInFlight--
      this.options.reevaluateIdleShutdown()
    }

    routedSessionId = result.agentSessionEnsure?.owner.ptyId ?? payload.sessionId
    if (result.exitedDuringStart) {
      // Nothing to attach: the program ended before publication and its session is gone.
      this.options.log.log('session-exited-during-start', {
        sessionId: routedSessionId,
        code: result.exitedDuringStart.code
      })
      return {
        isNew: true,
        snapshot: null,
        pid: result.pid,
        shellState: result.shellState,
        incarnationId: result.incarnationId,
        wslDistro: result.wslDistro,
        programSession: true as const,
        exitedDuringStart: result.exitedDuringStart
      }
    }
    if (
      this.options.connections.get(clientId) !== client ||
      !client.authenticatedPairEstablished ||
      client.streamSocket === null
    ) {
      this.options.host.detach(routedSessionId, result.attachToken)
      throw new TerminalAttachCanceledError(routedSessionId)
    }
    this.options.attachments.attach(routedSessionId, clientId, result.attachToken)
    this.options.streamDataBatcher.refreshSessionDroppability(routedSessionId)
    if (this.options.transientFactRelay.isBackgrounded(routedSessionId)) {
      this.options.streamDataBatcher.enqueueControlEvent(clientId, routedSessionId, {
        type: 'event',
        event: 'sessionBackgroundMarker',
        sessionId: routedSessionId,
        payload: { background: true }
      })
    }
    this.options.log.log(result.isNew ? 'session-created' : 'session-attached', {
      sessionId: routedSessionId,
      pid: result.pid
    })
    return {
      isNew: result.isNew,
      snapshot: result.snapshot,
      pid: result.pid,
      shellState: result.shellState,
      incarnationId: result.incarnationId,
      ...(result.launchAgent ? { launchAgent: result.launchAgent } : {}),
      ...(result.launchNote !== undefined ? { launchNote: result.launchNote } : {}),
      wslDistro: result.wslDistro,
      ...(result.historySeeded !== undefined ? { historySeeded: result.historySeeded } : {}),
      ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
      ...(result.cwdReadableByDaemon !== undefined
        ? { cwdReadableByDaemon: result.cwdReadableByDaemon }
        : {}),
      ...(result.inputClosed ? { inputClosed: true as const } : {}),
      ...(result.programSession ? { programSession: true as const } : {}),
      // The gate's count as this spawn left it, so a start can report it with no request of its own.
      ...(result.isNew
        ? {
            hostTerminalUsage: this.options.hostTerminalUsage(),
            releaseUsersRecorded: true as const
          }
        : {})
    }
  }

  private createStreamClient(
    clientId: string,
    sessionId: () => string
  ): CreateOrAttachOptions['streamClient'] {
    return {
      onData: (data, rawLength = data.length, transformed = false, seq) => {
        const routedSessionId = sessionId()
        this.options.transientFactRelay.onSessionData(routedSessionId, data)
        const lastInputAt = this.options.attachments.lastInputAt(routedSessionId)
        const isInteractiveOutput =
          data.length <= DaemonTerminalAdmission.INTERACTIVE_OUTPUT_MAX_CHARS &&
          lastInputAt !== undefined &&
          performance.now() - lastInputAt <= DaemonTerminalAdmission.INTERACTIVE_OUTPUT_WINDOW_MS
        this.options.streamDataBatcher.enqueue(clientId, routedSessionId, data, {
          flushImmediately: isInteractiveOutput,
          flushMaxChars: DaemonTerminalAdmission.INTERACTIVE_OUTPUT_MAX_CHARS,
          rawLength,
          transformed,
          seq
        })
      },
      onInputClosed: (incarnationId) => {
        const routedSessionId = sessionId()
        this.options.streamDataBatcher.enqueueControlEvent(clientId, routedSessionId, {
          type: 'event',
          event: 'inputClosed',
          sessionId: routedSessionId,
          payload: { incarnationId }
        })
        this.options.streamDataBatcher.flush(clientId)
      },
      onExit: (code, incarnationId, cause, completedOutput) => {
        const routedSessionId = sessionId()
        this.options.log.log('session-exited', {
          sessionId: routedSessionId,
          code,
          ...sessionExitCauseLogFields(cause)
        })
        this.options.streamDataBatcher.enqueueControlEvent(clientId, routedSessionId, {
          type: 'event',
          event: 'exit',
          sessionId: routedSessionId,
          payload: {
            code,
            incarnationId,
            ...(cause ? { cause } : {}),
            ...(completedOutput ? { completedOutput } : {})
          }
        })
        this.options.streamDataBatcher.flush(clientId)
        recordDaemonStreamBacklogEvent('sessionExit', {
          sessionIdSuffix: routedSessionId.slice(-10)
        })
        this.options.transientFactRelay.onSessionExit(routedSessionId)
        this.options.streamDataBatcher.refreshSessionDroppability(routedSessionId)
        this.options.attachments.release(routedSessionId)
        this.options.reevaluateIdleShutdown()
      }
    }
  }
}
