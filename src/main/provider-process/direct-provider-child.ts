import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { ProviderChild, ProviderOwnerProcess } from './provider-child'
import { notifyProviderChild } from './provider-child'
import type { ProviderSpawnSpec } from './provider-process-supervisor'
import { publishProviderOwnership, providerOwnershipDirectory } from './provider-ownership-journal'
import { readBootstrapStatus, withProviderBootstrapDeadline } from './provider-bootstrap-status'
import { observeProviderLeaderOutcome, type ProviderLeaderOutcome } from './provider-leader-outcome'
import type { ProviderControlCompletion } from './provider-control-completion'
import { assertProviderSpawnAllowed, trackHostLaunch } from '../startup/quit/host-shutdown-state'
import { DirectProviderStop, wireDirectProviderTransport } from './direct-provider-stop'
import { drainDirectProviderOutput } from './direct-provider-output-drain'
import { providerExecFailure, reportProviderLaunchFailure } from './provider-launch-failure'
import { ProviderFaultOwnership } from './provider-fault-ownership'
import * as group from './direct-provider-group-reap'

type Ownership = Awaited<ReturnType<typeof publishProviderOwnership>>

export class DirectProviderChild extends EventEmitter implements ProviderChild {
  readonly ready: Promise<void>
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  connected = true
  groupVerdict: 'exited' | 'live' | 'unverifiable' = 'unverifiable'
  writerPid?: number
  watcherPid?: number
  pid?: number
  private publication?: Promise<Ownership>
  private ownership?: Ownership
  private readonly wired: ReturnType<typeof wireDirectProviderTransport>
  private readonly stop: DirectProviderStop
  private canceled = false
  private released = false
  private outcome?: ProviderLeaderOutcome | null
  private readonly leaderOutcome: Promise<ProviderLeaderOutcome | null>
  private settled = false
  private failure?: Promise<Error>
  private readonly faultOwnership = new ProviderFaultOwnership()
  private reapTask?: Promise<void>
  private reapAbort?: AbortController
  private fallbackReap = false
  private nativeCompletion?: ProviderControlCompletion
  private readonly watcherEnded = Promise.withResolvers<void>()
  private readonly reapRequested = Promise.withResolvers<void>()

  constructor(
    readonly raw: ProviderOwnerProcess,
    private readonly spec: ProviderSpawnSpec,
    private readonly bootId: string | null
  ) {
    super()
    const reap = (e?: boolean): boolean => this.forceReap(undefined, e)
    this.stop = new DirectProviderStop(spec, () => this.wired.control, reap)
    const onError = (error: unknown): void => {
      this.failure ??= reportProviderLaunchFailure(error, this.spec, (f) =>
        notifyProviderChild(this, 'error', f)
      )
      this.cancelLaunch()
    }
    this.wired = wireDirectProviderTransport(raw, this, {
      stdinFinish: () => this.stdinEnded(),
      stdinEnd: () => this.faultOwnership.stop('stdin', this.wired.input.end),
      stdinEndRequest: this.refreshProtected ? () => this.stdinEnded() : undefined,
      controlEnd: (c) => void ((this.connected = false), this.transportEnded(c)),
      watcherEnd: () => this.watcherEnded.resolve(),
      cancel: this.cancelLaunch,
      error: onError
    })
    this.leaderOutcome = observeProviderLeaderOutcome(raw)
    void this.leaderOutcome.then((outcome) => {
      this.outcome = outcome
      if (outcome !== null) {
        this.wired.input.release()
      }
      if (this.leaderExited && this.connected) {
        this.stop.leaderExited(this.released)
      } else if (this.leaderExited || this.connected) {
        this.transportEnded()
      }
      void this.settle()
    })
    const start = () =>
      this.start(this.wired.status ? readBootstrapStatus(this.wired.status) : null)
    this.ready = withProviderBootstrapDeadline(start, raw).catch(async (error: unknown) => {
      onError(error)
      throw await this.failure
    })
    void trackHostLaunch(this.ready).catch(() => {})
  }

  get leaderExited(): boolean {
    return (
      this.raw.pid !== undefined &&
      (this.outcome != null || (this.writerPid !== undefined && this.groupVerdict === 'exited'))
    )
  }

  get outcomeLost(): boolean {
    return this.outcome === null && this.pid !== undefined && !this.failure
  }

  get numericIdentityRetired(): boolean {
    return this.settled || this.outcome !== undefined || this.groupVerdict === 'exited'
  }
  get refreshProtected(): boolean {
    return this.spec.claudeRefreshLock !== undefined
  }
  remainingRefreshMs(): number {
    return this.released && !this.leaderExited ? this.stop.remainingRefreshMs() : 0
  }

  private async start(bootstrap: ReturnType<typeof readBootstrapStatus> | null): Promise<void> {
    if (this.raw.pid === undefined) {
      // A hosted launch reports its PID later; a failed spawn rejects with its error.
      await once(this.raw, 'spawn').catch(async (error: Error) => {
        throw await (this.failure ?? error)
      })
    }
    if (!bootstrap || !this.wired.gate || !this.wired.control || !this.raw.pid) {
      throw new Error('Provider bootstrap control pipes are unavailable')
    }
    const { leaderPid, watcherPid } = await bootstrap.initial
    this.writerPid = leaderPid
    this.watcherPid = watcherPid
    if (this.canceled || this.outcome !== undefined) {
      throw new Error('Provider launch canceled before registration')
    }
    const dir = this.bootId !== null ? providerOwnershipDirectory() : ''
    const base = [dir, this.bootId, leaderPid, watcherPid, this.raw.pid] as const
    this.publication = publishProviderOwnership(...base, this.refreshProtected ? 2 : 1)
    this.ownership = await this.publication
    if (this.canceled) {
      await this.ownership.remove()
    }
    if (this.canceled || this.outcome !== undefined) {
      throw new Error('Provider launch canceled before execution')
    }
    bootstrap.checkGated()
    assertProviderSpawnAllowed()
    this.released = true
    this.wired.gate.end('g\n')
    const errno = await bootstrap.ended
    if (errno !== null) {
      throw providerExecFailure(this.spec.command, errno)
    }
    if (this.canceled) {
      throw new Error('Provider bootstrap ended before launch completed')
    }
    this.pid = leaderPid
    notifyProviderChild(this, 'spawn')
  }

  private get active(): boolean {
    return !this.settled && this.groupVerdict !== 'exited'
  }
  cancelPendingLaunch(): boolean {
    return !this.released && this.active && (this.cancelLaunch(), true)
  }
  requestNativeClose(i: 'term-brief' | 'reap'): boolean {
    const go = () => (i === 'reap' ? this.forceReap() : this.startTerm(false, true))
    return this.active && (this.released ? go() : this.cancelLaunch())
  }
  kill(s: NodeJS.Signals | number = 'SIGTERM'): boolean {
    const r = (sig: NodeJS.Signals | number) => group.signalLiveDirectProviderRoot(this, sig)
    return (
      this.active &&
      this.stop.routeKill(s, this.released, this.cancelLaunch, () => this.startTerm(), r)
    )
  }

  private readonly cancelLaunch = (): boolean => {
    this.canceled = true
    this.wired.gate?.destroy()
    return this.forceReap()
  }

  private defer(kind: 'stdin-end' | 'term' | 'reap', fn: () => void, cap = true): boolean {
    const ok = cap && this.refreshProtected && this.released && !this.leaderExited
    return this.faultOwnership.deferStop(kind, fn, ok ? this.publication : undefined)
  }

  private stdinEnded(): void {
    if (this.stop.canEndStdin && !this.settled) {
      const go = () => this.defer('stdin-end', () => this.stdinEnded()) || this.stop.stdinEnded()
      void (this.released ? go() : this.cancelLaunch())
    }
  }

  private startTerm(resend = false, brief = false): boolean {
    if (this.defer('term', () => this.startTerm(resend, brief))) {
      return false
    }
    const started = this.stop.term(brief)
    if (this.stop.reaping || (!started && !resend) || this.refreshProtected) {
      return false
    }
    return this.connected && this.wired.control?.writable && !this.wired.control.destroyed
      ? false
      : group.signalDirectProviderGroup(this, 'SIGTERM')
  }

  private transportEnded(completion?: ProviderControlCompletion): void {
    const onLost = (): void => {
      this.wired.input.end()
      this.stop.ownerLost(this.connected, () => this.startTerm(true))
    }
    const done = this.refreshProtected && completion === 'group-absent'
    if (this.settled || !this.released || this.outcome != null || done) {
      this.forceReap(completion)
      return
    }
    if (this.refreshProtected && this.connected) {
      onLost()
      return
    }
    void (this.refreshProtected && this.reapAbort?.abort())
    const after = (): void => {
      if (completion || this.stop.reaping || this.leaderExited) {
        this.forceReap(completion)
      } else if (!this.settled) {
        onLost()
      }
    }
    const normal = completion ? this.leaderOutcome.then((o) => o !== null) : undefined
    const waitMs = this.refreshProtected ? this.remainingRefreshMs() : 0
    this.faultOwnership.stopAfterCapture(this.publication, after, normal, waitMs)
  }

  private forceReap(completion = this.nativeCompletion, expired = false): boolean {
    const fallback = this.refreshProtected && !completion && (!this.connected || expired)
    const busy = this.settled || (this.reapTask && !completion && !(fallback && !this.fallbackReap))
    if (busy || this.defer('reap', () => this.forceReap(completion, expired), !completion)) {
      return false
    }
    this.nativeCompletion = completion
    const gated = !this.released && !this.ownership
    if (gated) {
      this.canceled = true
      this.wired.gate?.destroy()
      if (this.writerPid && this.outcome === undefined && !this.wired.control?.destroyed) {
        group.signalDirectProviderRoot(this.writerPid, 'SIGCONT')
      }
    }
    void (completion || gated ? this.stop.complete() : this.stop.reap())
    void (completion === 'group-absent' && this.faultOwnership.finish())
    if (completion || gated || fallback) {
      this.fallbackReap ||= fallback
      this.reapAbort?.abort()
    }
    this.reapAbort = new AbortController()
    const skip = completion || gated || this.refreshProtected
    const delivered = skip ? false : group.signalDirectProviderGroup(this, 'SIGKILL')
    const setV = (v: 'exited' | 'unverifiable') =>
      void (this.groupVerdict = this.groupVerdict === 'exited' ? 'exited' : v)
    const r = this.remainingRefreshMs()
    const delayMs = completion || gated ? 0 : this.stop.reapDelayMs(this.connected, expired, r)
    const fb = this.refreshProtected && !completion && !gated
    const onFb = fb ? () => this.faultOwnership.terminate(this.publication) : undefined
    this.reapTask = group.reapDirectProviderGroup(
      delivered,
      () => this.writerPid,
      () => this.publication,
      setV,
      () => this.faultOwnership.descendantsCleaned(),
      completion,
      this.reapAbort.signal,
      delayMs,
      onFb
    )
    this.reapRequested.resolve()
    return delivered
  }

  private async settle(): Promise<void> {
    await this.ready.catch(() => {}).then(() => this.failure)
    await this.faultOwnership.task
    const lost = this.outcome === null
    const retire =
      lost &&
      this.connected &&
      withTimeout(this.watcherEnded.promise, this.stop.maxStopMs, undefined)
    await group.joinCurrentProviderReap(() => this.reapTask)
    if (this.raw.pid !== undefined && this.groupVerdict !== 'exited') {
      const target = (lost ? this.reapRequested : this.watcherEnded).promise
      await withTimeout(target, this.stop.maxStopMs, undefined)
    }
    if (lost) {
      this.forceReap()
    }
    await retire
    await group.joinCurrentProviderReap(() => this.reapTask)
    await drainDirectProviderOutput(this.raw.stdout, this.raw.stderr, this.stdout, this.stderr)
    await group.joinCurrentProviderReap(() => this.reapTask)
    await this.faultOwnership.finish()
    this.settled = true
    this.connected = false
    this.wired.releaseRaw()
    this.exitCode = this.outcome?.code ?? null
    this.signalCode = this.outcome?.signal ?? null
    if (this.leaderExited) {
      notifyProviderChild(this, 'exit', this.exitCode, this.signalCode)
    }
    notifyProviderChild(this, 'close', this.exitCode, this.signalCode)
  }
}
