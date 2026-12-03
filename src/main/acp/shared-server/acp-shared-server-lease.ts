// One chat's AcpStructuredConnection lease on a shared ACP server process.
import { z } from 'zod'
import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { AcpPromptRequest } from '../protocol/acp-prompt-request'
import type { AcpSessionCallOptions } from '../protocol/acp-session-call'
import type { AcpSessionStarted, AcpSessionStartOptions } from '../protocol/acp-session-setup'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpRequestContext } from '../transport/acp-json-rpc-peer'
import * as leaseRpc from './acp-shared-server-lease-session-open'
import {
  AcpLeaseEventDispatcher,
  AcpLeaseExitState,
  AcpLeasePendingCalls,
  diagnoseLease
} from './acp-shared-server-lease-state'
import type { AcpSharedServerHost } from './acp-shared-server-types'

type Conn = AcpStructuredConnection

const SESSION_CLOSE_TIMEOUT_MS = 5_000

export class AcpSharedServerLease implements AcpStructuredConnection {
  readonly shared = true as const
  readonly kept = null
  readonly processTreeUnproven = false
  private readonly events = new AcpLeaseEventDispatcher()
  private readonly prompts: AcpPromptRequest
  private readonly pending = new AcpLeasePendingCalls()
  private readonly exitState = new AcpLeaseExitState()
  private starting?: Promise<AcpSessionStarted>
  private started?: AcpSessionStarted
  private leaseClosed = false
  private closeRequested = false
  private preCloseLost: Error | undefined
  private closeSessionId: string | null = null
  private sessionClosedProven = false
  private closingPromise: Promise<boolean> | null = null

  constructor(
    private readonly host: AcpSharedServerHost,
    private readonly options: AcpAgentConnectionOptions
  ) {
    this.prompts = new AcpPromptRequest(
      options.retryBusyPrompts === true,
      options.concurrentPrompts === true
    )
  }

  get closed() {
    return this.leaseClosed || this.host.closed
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
    if (this.leaseClosed) {
      throw new AcpConnectionClosedError()
    }
    await this.initialize()
    return this.pending.track(this.host.authenticate(methodId))
  }

  requestSessionFreeExtension: Conn['requestSessionFreeExtension'] = (
    method,
    params,
    timeoutMs = null
  ) =>
    leaseRpc.sendLeaseSessionFreeExtension(
      this.initialize,
      this.rawRequest,
      method,
      params,
      timeoutMs
    )
  forkSession: Conn['forkSession'] = (sessionId, cwd) =>
    leaseRpc.sendLeaseFork(this.invoke, sessionId, cwd)
  listSessions: Conn['listSessions'] = (params) => this.invoke('session/list', params, z.unknown())
  closeSession: Conn['closeSession'] = (sessionId, timeoutMs = 10_000) =>
    this.rawRequest('session/close', { sessionId }, timeoutMs)

  start(
    options: AcpSessionStartOptions,
    received?: (started: AcpSessionStarted) => void
  ): Promise<AcpSessionStarted> {
    if (this.started) {
      return Promise.resolve(this.started)
    }
    if (this.leaseClosed) {
      return Promise.reject(new AcpConnectionClosedError())
    }
    this.starting ??= leaseRpc
      .openSharedServerLeaseSession({
        host: this.host,
        options,
        isClosed: () => this.leaseClosed,
        initialize: this.initialize,
        trackPending: (p) => this.pending.track(p),
        call: this.invoke,
        bindSessionId: (id) => this.events.bind(this.host, this, id),
        unbindSessionId: () => this.events.unbind(this.host, this),
        onStarted: (started) => {
          this.started = started
        },
        received
      })
      .catch((error) => {
        this.starting = undefined
        throw error
      })
    return this.starting
  }

  prompt: Conn['prompt'] = (prompt, meta, received, rejected) =>
    leaseRpc.sendLeasePrompt(
      this.prompts,
      this.invoke,
      this.sessionId(),
      prompt,
      meta,
      received,
      rejected
    )

  cancel: Conn['cancel'] = (options = {}) =>
    !this.started
      ? Promise.reject(new Error('ACP session has not started'))
      : this.leaseClosed
        ? Promise.reject(new AcpConnectionClosedError())
        : leaseRpc.sendLeaseCancel(
            this.prompts,
            (m, p) => this.host.notify(m, p),
            this.started.sessionId,
            options
          )

  setModel: Conn['setModel'] = (modelId, meta, timeoutMs = null) =>
    leaseRpc.sendLeaseSetModel(this.invoke, this.sessionId(), modelId, meta, timeoutMs)

  setConfigOption: Conn['setConfigOption'] = (configId, value, meta, received, timeoutMs = null) =>
    leaseRpc.sendLeaseSetConfigOption(
      this.invoke,
      this.sessionId(),
      configId,
      value,
      meta,
      received,
      timeoutMs
    )

  requestExtension: Conn['requestExtension'] = (method, params, timeoutMs = 30_000) => {
    this.sessionId()
    return leaseRpc.sendLeaseExtension(this.rawRequest, method, params, timeoutMs)
  }

  // Pause only this lease's notification delivery; never stall shared stdout for sibling chats.
  pauseReading = (): void => this.events.pause()
  resumeReading = (): void =>
    this.events.resume(() => this.leaseClosed, this.options, this.diagnose)

  deliverNotification = (method: string, params: unknown): void =>
    this.events.deliverNotification(this.leaseClosed, method, params, this.options, this.diagnose)

  handleRequest = (method: string, params: unknown, context: AcpRequestContext): unknown =>
    this.events.handleRequest(
      this.leaseClosed,
      this.started?.sessionId,
      method,
      params,
      context,
      this.options,
      this.diagnose
    )

  close(error: Error = new AcpConnectionClosedError()): Promise<boolean> {
    if (this.closingPromise) {
      return this.closingPromise
    }
    if (!this.closeRequested) {
      this.preCloseLost = this.host.lostBeforeExit
      this.closeRequested = true
    }
    this.closeSessionId ??= this.started?.sessionId ?? this.events.registeredSessionId
    this.detach(error)
    const run = (async () => {
      const proven = await leaseRpc.closeSharedServerLeaseSession(
        this.host,
        this.closeSessionId,
        SESSION_CLOSE_TIMEOUT_MS
      )
      if (!proven && !this.host.exited) {
        return false
      }
      this.sessionClosedProven = true
      this.exitState.finish(
        error,
        true,
        { code: 0, signal: null, processless: false },
        this.closeRequested,
        this.lostBeforeExit,
        this.options.onExit,
        this.diagnose
      )
      this.host.releaseLease(this)
      return true
    })()
    this.closingPromise = run.then((ok) => (ok ? true : ((this.closingPromise = null), false)))
    return this.closingPromise
  }

  handleServerLost(error: Error): void {
    if (this.leaseClosed) {
      return
    }
    this.detach(error)
    this.options.onClose?.(error)
  }

  handleServerExited(error: Error, exit: NonNullable<Conn['exitStatus']>, expected: boolean): void {
    this.detach(error)
    this.sessionClosedProven = true
    this.exitState.finish(
      error,
      this.closeRequested || expected,
      exit,
      this.closeRequested,
      this.lostBeforeExit,
      this.options.onExit,
      this.diagnose
    )
  }

  private detach(error: Error): void {
    this.leaseClosed = true
    this.events.unbind(this.host, this)
    this.prompts.close(error)
    this.host.abandonRequests(this.pending.takeRequestIds(), error)
    this.pending.rejectAll(error)
    this.events.clear()
  }

  private sessionId(): string {
    if (!this.started) {
      throw new Error('ACP session has not started')
    }
    return this.started.sessionId
  }

  private readonly rawRequest = (
    method: string,
    params: unknown,
    timeoutMs: number | null
  ): Promise<unknown> => {
    if (this.leaseClosed) {
      return Promise.reject(new AcpConnectionClosedError())
    }
    let untrack: (() => void) | undefined
    const req = this.host
      .requestRaw(method, params, timeoutMs, (id) => {
        untrack = this.pending.trackId(id)
      })
      .finally(() => untrack?.())
    return this.pending.track(req)
  }

  private readonly invoke = <T>(
    method: string,
    params: unknown,
    schema: z.ZodType<T>,
    received?: (response: T) => void,
    timeoutMs: number | null = null,
    options?: AcpSessionCallOptions
  ): Promise<T> => {
    if (this.leaseClosed) {
      return Promise.reject(new AcpConnectionClosedError())
    }
    let untrack: (() => void) | undefined
    // Keep session/new tracked only for orphan cleanup if the lease closes mid-create.
    const onId = (id: number): void => {
      if (method !== 'session/new') {
        untrack = this.pending.trackId(id)
      }
      options?.onId?.(id)
    }
    const req = this.host
      .invoke(this, method, params, schema, this.options.onAuthAnswered, received, timeoutMs, {
        ...options,
        onId
      })
      .finally(() => untrack?.())
    return this.pending.track(req)
  }

  private readonly diagnose = (message: string): void =>
    diagnoseLease(this.options.onDiagnostic, message)
}
