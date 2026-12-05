// One chat's AcpStructuredConnection lease on a shared ACP server process.
import { z } from 'zod'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpKeptSession } from '../process/acp-kept-session'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { AcpPromptRequest } from '../protocol/acp-prompt-request'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import type { AcpSessionStarted, AcpSessionStartOptions } from '../protocol/acp-session-setup'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import * as leaseCalls from './acp-shared-server-lease-calls'
import * as leaseRpc from './acp-shared-server-lease-rpc'
import * as leaseOpen from './acp-shared-server-lease-session-open'
import * as leaseState from './acp-shared-server-lease-state'
import type { AcpSharedServerHost } from './acp-shared-server-types'

type Conn = AcpStructuredConnection
const DEFAULT_SESSION_CLOSE_TIMEOUT_MS = 5_000

export class AcpSharedServerLease implements AcpStructuredConnection {
  readonly shared = true as const
  readonly relayId: string | undefined
  readonly processTreeUnproven = false
  handedOff = false
  startedSessionId?: string
  private readonly pending = new leaseState.AcpLeasePendingCalls()
  private readonly exitState = new leaseState.AcpLeaseExitState()
  private starting?: Promise<AcpSessionStarted>
  private started?: AcpSessionStarted
  private leaseClosed = false
  private closeRequested = false
  private preCloseLost: Error | undefined
  private detachError: Error | undefined
  private readonly unresolvedCreates = new Set<leaseCalls.InFlightSessionCreate>()
  private sessionClosedProven = false
  private drainedWithSiblingsOnClose = false
  private closingPromise: Promise<boolean> | null = null
  private readonly events: leaseState.AcpLeaseEventDispatcher
  private readonly prompts: AcpPromptRequest
  private readonly sessions: leaseOpen.AcpLeaseSessionTracker

  constructor(
    private readonly host: AcpSharedServerHost,
    private readonly options: AcpAgentConnectionOptions,
    private readonly closeTimeoutMs = DEFAULT_SESSION_CLOSE_TIMEOUT_MS,
    readonly leaseId?: string,
    readonly kept: AcpKeptSession | null = null,
    readonly chatSessionId?: string,
    claimedSid?: string
  ) {
    this.relayId = host.relayId
    this.events = new leaseState.AcpLeaseEventDispatcher(options, this.diagnose)
    this.sessions = new leaseOpen.AcpLeaseSessionTracker(
      (id) => this.host.reserveClosingSession(id, this),
      (id) => this.host.releaseClosingSession(id, this)
    )
    leaseRpc.bindKeptLeaseHold(kept, this.events, this.sessions, () => this.leaseClosed, claimedSid)
    this.prompts = new AcpPromptRequest(!!options.retryBusyPrompts, !!options.concurrentPrompts)
  }

  dropClaimedSession = (sessionId: string): void => this.sessions.delete(sessionId)

  onAgentTurnEnded = (): void =>
    void (this.started && this.host.turnsFor?.(this.started.sessionId)?.agentTurnEnded())
  get closed() {
    return this.leaseClosed || this.host.closed
  }
  get sharedHasLiveSiblings() {
    return this.drainedWithSiblingsOnClose || (!this.host.closed && this.host.hasActiveLeases)
  }
  get sharedServerLoginInvalidated() {
    return this.host.loginInvalidated
  }
  get spawned() {
    return this.host.spawned
  }
  get pid() {
    return this.host.pid
  }
  get exited() {
    return this.exitState.exited || this.host.exited
  }
  get spawnAbsence() {
    return this.host.spawnAbsence
  }
  get exitStatus() {
    return this.exitState.status ?? this.host.exitStatus
  }
  get lastCloseResult() {
    return this.sessionClosedProven && this.closeRequested
      ? { root: 'exited' as const, tree: 'exited' as const }
      : this.host.lastCloseResult
  }
  get lostBeforeExit() {
    return this.closeRequested ? this.preCloseLost : this.host.lostBeforeExit
  }
  stderrTail = () => this.host.stderrTail()
  subscribe: Conn['subscribe'] = (listener) => this.events.subscribe(listener)
  onExit: Conn['onExit'] = (listener) =>
    this.exitState.onExit(listener, this.closeRequested, this.lostBeforeExit)
  retireSharedServer = (): void => this.host.retireIfSolo(this)
  initialize: Conn['initialize'] = () =>
    this.leaseClosed
      ? Promise.reject(new AcpConnectionClosedError())
      : this.pending.track(this.host.initialize())
  authenticate: Conn['authenticate'] = async (methodId) => {
    await this.initialize()
    return this.leaseClosed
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
    if (this.started || this.leaseClosed) {
      return this.started
        ? Promise.resolve(this.started)
        : Promise.reject(new AcpConnectionClosedError())
    }
    this.starting ??= leaseOpen
      .openSharedServerLeaseSession({
        host: this.host,
        options,
        kept: this.kept,
        isClosed: () => this.leaseClosed,
        initialize: this.initialize,
        trackPending: (p) => this.pending.track(p),
        call: this.invoke,
        bindSessionId: (id) => this.events.bind(this.host, this, id),
        unbindSessionId: () => this.events.unbind(this.host, this),
        sessions: this.sessions,
        closeTrackedSession: (id) =>
          void this.sessions.closeOne(this.host, id, this.closeTimeoutMs),
        onStarted: (started) => {
          this.sessions.add(started.sessionId)
          this.host.turnsFor?.(started.sessionId)
          this.started = started
          this.startedSessionId = started.sessionId
        },
        received
      })
      .catch((error) => {
        this.starting = undefined
        throw error
      })
    return this.starting
  }

  prompt: Conn['prompt'] = (p, m, r, rej) =>
    leaseRpc.sendLeasePrompt(this.prompts, this.invoke, this.sessionId(), p, m, r, rej)
  cancel: Conn['cancel'] = (options = {}) =>
    leaseRpc.sendLeaseCancel(
      this.prompts,
      (m, p) => this.host.notify(m, p),
      this.started?.sessionId,
      this.leaseClosed,
      options
    )
  setModel: Conn['setModel'] = (id, m, t = null) =>
    leaseRpc.sendLeaseSetModel(this.invoke, this.sessionId(), id, m, t)
  setConfigOption: Conn['setConfigOption'] = (id, v, m, r, t = null) =>
    leaseRpc.sendLeaseSetConfigOption(this.invoke, this.sessionId(), id, v, m, r, t)
  requestExtension: Conn['requestExtension'] = (m, p, t = 30_000) => (
    this.sessionId(),
    leaseRpc.sendLeaseExtension(this.rawRequest, m, p, t)
  )

  // Pause only this lease's delivery queue; never stall shared stdout for sibling chats.
  pauseReading = (): void => this.events.pause()
  resumeReading = (): void => this.events.resume(() => this.leaseClosed)
  deliverNotification = (method: string, params: unknown): void =>
    this.events.deliverNotification(this.leaseClosed, method, params, this.handleServerLost)
  deliverSettlement = (run: () => void): void =>
    this.events.deliverSettlement(run, null, () => this.leaseClosed, this.handleServerLost, run)
  handleRequest = (method: string, params: unknown, context: AcpRequestContext): unknown =>
    this.events.handleRequest(this.leaseClosed, this.started?.sessionId, method, params, context)

  close(error: Error = new AcpConnectionClosedError()): Promise<boolean> {
    if (this.closingPromise) {
      return this.closingPromise
    }
    if (!this.closeRequested) {
      this.preCloseLost = this.host.lostBeforeExit
      this.closeRequested = true
    }
    // Defer retired-idle root stop until after closeSharedLease so an async root close does not
    // mark host.closed before this lease attempts session/close.
    this.detach(error, { deferHostNotification: true })
    this.drainedWithSiblingsOnClose = false
    const onFailed = (): void => {
      this.drainedWithSiblingsOnClose = !this.host.closed && this.host.hasActiveLeases
      this.closingPromise = null
      this.host.onLeaseDetached(this)
    }
    const run = leaseCalls.closeSharedLease({
      host: this.host,
      closeTimeoutMs: this.closeTimeoutMs,
      unresolvedCreates: this.unresolvedCreates,
      sessions: this.sessions,
      handedOff: this.handedOff,
      onProven: () => {
        this.finishExit(error, true, { code: 0, signal: null, processless: false })
        this.host.releaseLease(this)
      }
    })
    this.closingPromise = run.then(
      (ok) => (ok ? true : (onFailed(), false)),
      (err: unknown) => (onFailed(), Promise.reject(err))
    )
    return this.closingPromise
  }

  handleServerLost = (error: Error): void => {
    if (!this.leaseClosed) {
      this.detach(error)
      this.options.onClose?.(error)
    }
  }

  handleServerExited(error: Error, exit: NonNullable<Conn['exitStatus']>, expected: boolean): void {
    this.unresolvedCreates.forEach((create) => create.settle())
    this.unresolvedCreates.clear()
    this.detach(error)
    this.sessions.clear()
    this.finishExit(error, this.closeRequested || expected, exit)
  }

  private detach(error: Error, options?: { deferHostNotification?: boolean }): void {
    if (this.leaseClosed) {
      return
    }
    this.leaseClosed = true
    this.detachError ??= error
    this.events.unbind(this.host, this)
    this.prompts.close(error)
    this.host.abandonRequests(this.pending.takeRequests(), error)
    this.pending.rejectAll(error)
    this.events.clear()
    if (!options?.deferHostNotification) {
      this.host.onLeaseDetached(this)
    }
  }

  private finishExit(error: Error, expected: boolean, exit: NonNullable<Conn['exitStatus']>): void {
    this.sessionClosedProven = true
    this.drainedWithSiblingsOnClose = false
    const { closeRequested, lostBeforeExit, options, diagnose } = this
    this.exitState.finish(
      error,
      expected,
      exit,
      closeRequested,
      lostBeforeExit,
      options.onExit,
      diagnose
    )
  }

  private sessionId = (): string => leaseRpc.requireLeaseSessionId(this.started?.sessionId)

  private readonly rawRequest = (m: string, p: unknown, t: number | null) =>
    leaseCalls.sendTrackedRawLeaseRequest(this.host, this.pending, () => this.leaseClosed, m, p, t)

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
      isClosed: () => this.leaseClosed,
      onOverflow: this.handleServerLost,
      onAuthAnswered: this.options.onAuthAnswered,
      beginCreate: this.beginCreate,
      onCreatedSessionId: (id) => this.sessions.add(id),
      closeOrphanSession: (id) => void this.sessions.closeOne(this.host, id, this.closeTimeoutMs),
      method,
      params,
      schema,
      received,
      timeoutMs,
      options,
      startedSessionId: this.started?.sessionId
    })

  private readonly beginCreate = () =>
    leaseCalls.createInFlightSessionCreate({
      host: this.host,
      isClosed: () => this.leaseClosed,
      isClosing: () => this.closingPromise !== null,
      sessions: this.sessions,
      closeOrphanSession: (id) => this.sessions.closeOne(this.host, id, this.closeTimeoutMs),
      onOrphanSettled: () => {
        const err = this.detachError ?? new AcpConnectionClosedError()
        const exit = { code: 0, signal: null, processless: false }
        this.finishExit(err, this.closeRequested, exit)
        this.host.releaseLease(this)
      },
      unresolvedCreates: this.unresolvedCreates
    })

  private readonly diagnose = (msg: string): void =>
    leaseState.diagnoseLease(this.options.onDiagnostic, msg)
}
