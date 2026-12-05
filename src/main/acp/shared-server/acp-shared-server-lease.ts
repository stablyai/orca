// One chat's AcpStructuredConnection lease on a shared ACP server process.
import { z } from 'zod'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { AcpPromptRequest } from '../protocol/acp-prompt-request'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import type { AcpSessionStarted, AcpSessionStartOptions } from '../protocol/acp-session-setup'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import type { AcpKeptSessionLike } from './acp-shared-server-kept-lease'
import * as leaseCalls from './acp-shared-server-lease-calls'
import { AcpSharedServerLeaseLifecycle } from './acp-shared-server-lease-lifecycle'
import * as leaseRpc from './acp-shared-server-lease-rpc'
import * as leaseOpen from './acp-shared-server-lease-session-open'
import * as leaseState from './acp-shared-server-lease-state'
import type { AcpSharedServerHost } from './acp-shared-server-types'

type Conn = AcpStructuredConnection
const DEFAULT_SESSION_CLOSE_TIMEOUT_MS = 5_000

export class AcpSharedServerLease implements AcpStructuredConnection {
  readonly shared = true as const
  readonly kept: AcpKeptSessionLike | null
  readonly relayId: string | undefined
  readonly sessionId: string | undefined
  readonly keepable: boolean
  readonly processTreeUnproven = false
  handedOff = false
  private readonly unregisterPooled: () => void
  private readonly events: leaseState.AcpLeaseEventDispatcher
  private readonly prompts: AcpPromptRequest
  private readonly pending = new leaseState.AcpLeasePendingCalls()
  private readonly sessions: leaseOpen.AcpLeaseSessionTracker
  private readonly lifecycle: AcpSharedServerLeaseLifecycle
  private starting?: Promise<AcpSessionStarted>
  private started?: AcpSessionStarted

  constructor(
    private readonly host: AcpSharedServerHost,
    private readonly options: AcpAgentConnectionOptions,
    private readonly closeTimeoutMs = DEFAULT_SESSION_CLOSE_TIMEOUT_MS,
    readonly leaseId?: string,
    meta?: { sessionId?: string; keepable?: boolean; keptWorkload?: string }
  ) {
    this.sessionId = meta?.sessionId
    this.keepable = meta?.keepable !== false
    this.relayId = host.keep?.relayId
    this.events = new leaseState.AcpLeaseEventDispatcher(options, this.diagnose)
    this.sessions = new leaseOpen.AcpLeaseSessionTracker(
      (id) => this.host.reserveClosingSession(id, this),
      (id) => this.host.releaseClosingSession(id, this)
    )
    this.prompts = new AcpPromptRequest(
      options.retryBusyPrompts === true,
      options.concurrentPrompts === true
    )
    this.kept =
      meta?.keptWorkload && this.sessionId && host.keep
        ? host.keep.createLeaseKeptSession(this.sessionId, this)
        : null
    this.unregisterPooled = leaseRpc.registerPooledLease(
      this.host,
      this,
      () => this.lifecycle.leaseClosed
    )
    this.lifecycle = new AcpSharedServerLeaseLifecycle(
      this,
      this.host,
      this.options,
      this.events,
      this.prompts,
      this.pending,
      this.sessions,
      this.closeTimeoutMs,
      this.unregisterPooled,
      this.diagnose
    )
  }

  markHandedOffForQuit = (): void => this.lifecycle.markHandedOffForQuit()

  get closed() {
    return this.handedOff || this.lifecycle.leaseClosed || this.host.closed
  }
  get keptAccountKey() {
    return this.kept ? this.host.spec?.accountKey : undefined
  }
  get sharedHasLiveSiblings() {
    return (
      this.lifecycle.drainedWithSiblingsOnClose || (!this.host.closed && this.host.hasActiveLeases)
    )
  }
  get spawned() {
    return this.host.spawned
  }
  get pid() {
    return this.host.pid
  }
  get exited() {
    return this.lifecycle.exitState.exited || this.host.exited
  }
  get spawnAbsence() {
    return this.host.spawnAbsence
  }
  get exitStatus() {
    return this.lifecycle.exitState.status ?? this.host.exitStatus
  }
  get lastCloseResult() {
    return this.lifecycle.sessionClosedProven && this.lifecycle.closeRequested
      ? { root: 'exited' as const, tree: 'exited' as const }
      : this.host.lastCloseResult
  }
  get lostBeforeExit() {
    return this.lifecycle.closeRequested ? this.lifecycle.preCloseLost : this.host.lostBeforeExit
  }
  stderrTail = () => this.host.stderrTail()
  subscribe: Conn['subscribe'] = (listener) => this.events.subscribe(listener)
  onExit: Conn['onExit'] = (listener) =>
    this.lifecycle.exitState.onExit(listener, this.lifecycle.closeRequested, this.lostBeforeExit)
  retireSharedServer = (): void => this.host.retireIfSolo(this)
  initialize: Conn['initialize'] = () =>
    this.lifecycle.leaseClosed
      ? Promise.reject(new AcpConnectionClosedError())
      : this.pending.track(this.kept?.initialize() ?? this.host.initialize())
  authenticate: Conn['authenticate'] = async (methodId) => {
    await this.initialize()
    return this.lifecycle.leaseClosed
      ? Promise.reject(new AcpConnectionClosedError())
      : this.pending.track(this.host.authenticate(methodId))
  }

  requestSessionFreeExtension: Conn['requestSessionFreeExtension'] = (m, p, t = null) =>
    leaseRpc.sendLeaseSessionFreeExtension(this.initialize, this.rawRequest, m, p, t)
  forkSession: Conn['forkSession'] = (sessionId, cwd) =>
    leaseRpc.sendLeaseFork(this.invoke, sessionId, cwd)
  listSessions: Conn['listSessions'] = (params) => this.invoke('session/list', params, z.unknown())
  closeSession: Conn['closeSession'] = (sessionId, timeoutMs = 10_000) =>
    this.rawRequest('session/close', { sessionId }, timeoutMs)

  start(
    options: AcpSessionStartOptions,
    received?: (started: AcpSessionStarted) => void
  ): Promise<AcpSessionStarted> {
    if (this.started || this.lifecycle.leaseClosed) {
      return this.started
        ? Promise.resolve(this.started)
        : Promise.reject(new AcpConnectionClosedError())
    }
    this.starting ??= leaseOpen
      .openSharedServerLeaseSession({
        host: this.host,
        options,
        isClosed: () => this.lifecycle.leaseClosed,
        initialize: this.initialize,
        trackPending: (p) => this.pending.track(p),
        call: (method, params, schema, onResponse, timeoutMs, callOptions) =>
          this.kept?.answerStart(method, params, schema, onResponse) ??
          this.invoke(method, params, schema, onResponse, timeoutMs, callOptions),
        bindSessionId: (id) => this.events.bind(this.host, this, id),
        unbindSessionId: () => this.events.unbind(this.host, this),
        sessions: this.sessions,
        closeTrackedSession: (id) =>
          void this.sessions.closeOne(this.host, id, this.closeTimeoutMs),
        onStarted: (started) => {
          this.sessions.add(started.sessionId)
          this.started = started
          if (!this.kept) {
            leaseRpc.recordLeaseSessionStart(this.host.keep, this.sessionId, this.leaseId, started)
          }
        },
        received
      })
      .catch((error) => {
        this.starting = undefined
        throw error
      })
    return this.starting
  }

  prompt: Conn['prompt'] = (prompt, meta, received, rejected, tracking) =>
    leaseRpc.sendTrackedLeasePrompt({
      keep: this.host.keep,
      chatId: this.sessionId,
      prompts: this.prompts,
      invoke: this.invoke,
      providerSessionId: this.activeSessionId(),
      prompt,
      meta,
      received,
      rejected,
      tracking
    })
  cancel: Conn['cancel'] = (options = {}) => {
    if (!this.started || this.lifecycle.leaseClosed) {
      return Promise.reject(
        this.started ? new AcpConnectionClosedError() : new Error('ACP session has not started')
      )
    }
    return leaseRpc.sendLeaseCancel(
      this.prompts,
      (m, p) => this.host.notify(m, p),
      this.started.sessionId,
      options
    )
  }
  setModel: Conn['setModel'] = (id, m, t = null) =>
    leaseRpc.sendLeaseSetModel(
      this.invoke,
      this.activeSessionId(),
      id,
      m,
      t,
      this.host.keep,
      this.sessionId
    )
  setConfigOption: Conn['setConfigOption'] = (id, v, m, r, t = null) =>
    leaseRpc.sendLeaseSetConfigOption(
      this.invoke,
      this.activeSessionId(),
      id,
      v,
      m,
      r,
      t,
      this.host.keep,
      this.sessionId
    )
  requestExtension: Conn['requestExtension'] = (m, p, t = 30_000) => (
    this.activeSessionId(),
    leaseRpc.sendLeaseExtension(this.rawRequest, m, p, t)
  )

  // Pause only this lease's delivery queue; never stall shared stdout for sibling chats.
  pauseReading = (): void => this.events.pause()
  resumeReading = (): void => this.events.resume(() => this.lifecycle.leaseClosed)
  deliverNotification = (method: string, params: unknown): void =>
    this.events.deliverNotification(
      this.lifecycle.leaseClosed,
      method,
      params,
      this.handleServerLost
    )
  handleRequest = (method: string, params: unknown, context: AcpRequestContext): unknown =>
    this.events.handleRequest(
      this.lifecycle.leaseClosed,
      this.started?.sessionId,
      method,
      params,
      context
    )

  close = (error: Error = new AcpConnectionClosedError()): Promise<boolean> =>
    this.lifecycle.close(error)
  handleServerLost = (error: Error): void => this.lifecycle.handleServerLost(error)
  handleServerExited = (
    error: Error,
    exit: NonNullable<Conn['exitStatus']>,
    expected: boolean
  ): void => this.lifecycle.handleServerExited(error, exit, expected)

  private activeSessionId(): string {
    if (!this.started) {
      throw new Error('ACP session has not started')
    }
    return this.started.sessionId
  }

  private readonly rawRequest = (method: string, params: unknown, timeoutMs: number | null) =>
    this.lifecycle.rawRequest(method, params, timeoutMs)

  private readonly invoke = <T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    received?: (response: T) => void,
    timeoutMs: number | null = null,
    options?: AcpSessionCallOptions
  ): Promise<T> =>
    leaseCalls.invokeOrderedLeaseCall({
      host: this.host,
      lease: this,
      pending: this.pending,
      events: this.events,
      isClosed: () => this.lifecycle.leaseClosed,
      onOverflow: this.handleServerLost,
      onAuthAnswered: this.options.onAuthAnswered,
      beginCreate: this.lifecycle.beginCreate,
      onCreatedSessionId: (id) => this.sessions.add(id),
      closeOrphanSession: (id) => void this.sessions.closeOne(this.host, id, this.closeTimeoutMs),
      method,
      params,
      schema,
      received,
      timeoutMs,
      options
    })

  private readonly diagnose = (msg: string): void =>
    leaseState.diagnoseLease(this.options.onDiagnostic, msg)
}
