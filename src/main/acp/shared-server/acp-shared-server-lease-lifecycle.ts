import type { AcpAgentConnectionOptions } from '../process/acp-agent-connection'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpPromptRequest } from '../protocol/acp-prompt-request'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import * as leaseCalls from './acp-shared-server-lease-calls'
import type * as leaseOpen from './acp-shared-server-lease-session-open'
import * as leaseState from './acp-shared-server-lease-state'
import type { AcpSharedServerHost } from './acp-shared-server-types'

type Conn = AcpStructuredConnection

export class AcpSharedServerLeaseLifecycle {
  readonly exitState = new leaseState.AcpLeaseExitState()
  readonly unresolvedCreates = new Set<leaseCalls.InFlightSessionCreate>()
  leaseClosed = false
  closeRequested = false
  preCloseLost: Error | undefined
  detachError: Error | undefined
  sessionClosedProven = false
  drainedWithSiblingsOnClose = false
  closingPromise: Promise<boolean> | null = null

  constructor(
    private readonly lease: AcpSharedServerLease,
    private readonly host: AcpSharedServerHost,
    private readonly options: AcpAgentConnectionOptions,
    private readonly events: leaseState.AcpLeaseEventDispatcher,
    private readonly prompts: AcpPromptRequest,
    private readonly pending: leaseState.AcpLeasePendingCalls,
    private readonly sessions: leaseOpen.AcpLeaseSessionTracker,
    private readonly closeTimeoutMs: number,
    private readonly unregisterPooled: () => void,
    private readonly diagnose: (msg: string) => void
  ) {}

  markHandedOffForQuit(): void {
    this.lease.handedOff = true
    this.unregisterPooled()
    this.events.unbind(this.host, this.lease)
    this.events.clear()
  }

  rawRequest = (method: string, params: unknown, timeoutMs: number | null) =>
    leaseCalls.sendTrackedRawLeaseRequest({
      host: this.host,
      pending: this.pending,
      isClosed: () => this.leaseClosed,
      method,
      params,
      timeoutMs
    })

  beginCreate = () =>
    leaseCalls.createInFlightSessionCreate({
      host: this.host,
      isClosing: () => this.closingPromise !== null,
      sessions: this.sessions,
      closeOrphanSession: (id) => this.sessions.closeOne(this.host, id, this.closeTimeoutMs),
      onOrphanSettled: () => this.releaseIfOrphanClean(),
      unresolvedCreates: this.unresolvedCreates
    })

  close(error: Error): Promise<boolean> {
    if (this.lease.handedOff) {
      this.leaseClosed = true
      this.unregisterPooled()
      return Promise.resolve(true)
    }
    if (this.closingPromise) {
      return this.closingPromise
    }
    if (!this.closeRequested) {
      this.preCloseLost = this.host.lostBeforeExit
      this.closeRequested = true
    }
    this.detach(error, { deferHostNotification: true })
    this.drainedWithSiblingsOnClose = false
    const onFailed = (): void => {
      this.drainedWithSiblingsOnClose = !this.host.closed && this.host.hasActiveLeases
      this.closingPromise = null
      this.host.onLeaseDetached(this.lease)
    }
    const run = leaseCalls.closeSharedLease({
      host: this.host,
      closeTimeoutMs: this.closeTimeoutMs,
      unresolvedCreates: this.unresolvedCreates,
      sessions: this.sessions,
      onProven: () => {
        if (this.lease.sessionId && this.lease.leaseId) {
          this.host.keep?.partEnded(this.lease.sessionId, this.lease.leaseId)
        }
        this.finishExit(error, true, { code: 0, signal: null, processless: false })
        this.host.releaseLease(this.lease)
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

  detach(error: Error, options?: { deferHostNotification?: boolean }): void {
    if (this.leaseClosed) {
      return
    }
    this.leaseClosed = true
    this.unregisterPooled()
    this.detachError ??= error
    this.events.unbind(this.host, this.lease)
    this.prompts.close(error)
    this.host.abandonRequests(this.pending.takeRequests(), error)
    this.pending.rejectAll(error)
    this.events.clear()
    if (!options?.deferHostNotification) {
      this.host.onLeaseDetached(this.lease)
    }
  }

  finishExit(error: Error, expected: boolean, exit: NonNullable<Conn['exitStatus']>): void {
    this.unregisterPooled()
    this.sessionClosedProven = true
    this.drainedWithSiblingsOnClose = false
    const lostBeforeExit = this.closeRequested ? this.preCloseLost : this.host.lostBeforeExit
    this.exitState.finish(
      error,
      expected,
      exit,
      this.closeRequested,
      lostBeforeExit,
      this.options.onExit,
      this.diagnose
    )
  }

  releaseIfOrphanClean(): void {
    const busy =
      this.closingPromise !== null || this.unresolvedCreates.size > 0 || this.sessions.size > 0
    if (!this.leaseClosed || busy || (this.host.closed && !this.host.exited)) {
      return
    }
    const exit = { code: 0, signal: null, processless: false }
    this.finishExit(this.detachError ?? new AcpConnectionClosedError(), this.closeRequested, exit)
    this.host.releaseLease(this.lease)
  }
}
