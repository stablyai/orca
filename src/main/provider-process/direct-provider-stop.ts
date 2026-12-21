import { Duplex, Readable, Writable, type PassThrough } from 'node:stream'
import {
  PROVIDER_BRIEF_SIGTERM_GRACE_MS,
  PROVIDER_GROUP_REAP_TIMEOUT_MS,
  type ProviderSpawnSpec
} from './provider-process-supervisor'
import { CLAUDE_REFRESH_WAIT_MS } from '../claude-accounts/runtime-auth/claude-refresh-lock'
import {
  isProviderProbeOrPause,
  isProviderReapSignal,
  isProviderTermSignal
} from './direct-provider-group-reap'
import { ignoreProviderTransportError, type ProviderOwnerProcess } from './provider-child'
import { pipeDirectProviderInput } from './direct-provider-input'
import { pipeDirectProviderOutput } from './direct-provider-output-drain'
import {
  readProviderControlCompletion,
  type ProviderControlCompletion
} from './provider-control-completion'

export type ProviderControlCommand = 'stdin-end' | 'term' | 'term-brief' | 'reap' | 'leader-exit'

export function wireDirectProviderTransport(
  raw: ProviderOwnerProcess,
  streams: { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough },
  cb: Record<'stdinFinish' | 'stdinEnd' | 'watcherEnd' | 'cancel', () => void> & {
    stdinEndRequest?: () => void
    controlEnd: (c?: ProviderControlCompletion) => void
    error: (e: unknown) => void
  }
) {
  const [c, g, st, , dst] = raw.stdio?.slice(3) ?? []
  const dest = dst instanceof Writable ? dst : undefined
  const control = c instanceof Duplex ? c : undefined
  const gate = g instanceof Writable ? g : undefined
  const status = dest && st instanceof Readable ? st : null
  const input = pipeDirectProviderInput(
    dest,
    streams.stdin,
    cb.stdinFinish,
    cb.stdinEnd,
    cb.stdinEndRequest
  )
  const releaseOut = pipeDirectProviderOutput(raw, streams.stdout, streams.stderr)
  void (control
    ? readProviderControlCompletion(control, (comp) => void (cb.controlEnd(comp), cb.watcherEnd()))
    : cb.watcherEnd())
  gate?.on('error', cb.cancel)
  raw.once('error', cb.error)
  return {
    control,
    gate,
    status,
    input,
    releaseRaw: (): void => {
      raw.off('error', cb.error).on('error', ignoreProviderTransportError)
      gate?.off('error', cb.cancel).on('error', ignoreProviderTransportError)
      input.release()
      releaseOut()
      streams.stdin.destroy()
      control?.destroy()
      gate?.destroy()
    }
  }
}

/** The native watcher owns deadlines; this runtime backs up a stalled watcher and stands in for a lost one. */
export class DirectProviderStop {
  private phase: 'idle' | 'stdin' | 'term' | 'reap' = 'idle'
  private briefSent = false
  private watchdog?: NodeJS.Timeout
  private stdinDeadline = 0
  private termDeadline = 0
  private stopStartedAt = 0

  constructor(
    private readonly spec: ProviderSpawnSpec,
    private readonly control: () => Writable | undefined,
    private readonly forceReap: (expired?: boolean) => boolean
  ) {}

  private get refreshAllowanceMs(): number {
    return this.spec.claudeRefreshLock ? CLAUDE_REFRESH_WAIT_MS : 0
  }

  remainingRefreshMs(): number {
    const allow = this.refreshAllowanceMs
    return allow
      ? Math.max(0, (this.stopStartedAt ||= performance.now()) + allow - performance.now())
      : 0
  }

  reapDelayMs(connected: boolean, expired: boolean, refreshMs: number): number {
    return this.spec.claudeRefreshLock
      ? refreshMs + (connected && !expired ? PROVIDER_GROUP_REAP_TIMEOUT_MS : 0)
      : 0
  }

  get maxStopMs(): number {
    const { stdinEndGraceMs, sigtermGraceMs } = this.spec
    return (
      stdinEndGraceMs + sigtermGraceMs + PROVIDER_GROUP_REAP_TIMEOUT_MS + this.refreshAllowanceMs
    )
  }

  get reaping(): boolean {
    return this.phase === 'reap'
  }
  get canEndStdin(): boolean {
    return this.spec.lifetime === 'session' && this.phase === 'idle'
  }

  routeKill(
    sig: NodeJS.Signals | number,
    released: boolean,
    cancel: () => boolean,
    term: () => boolean,
    root: (s: NodeJS.Signals | number) => boolean
  ): boolean {
    if (!released && !isProviderProbeOrPause(sig)) {
      return cancel()
    }
    return isProviderReapSignal(sig)
      ? this.forceReap()
      : isProviderTermSignal(sig)
        ? term()
        : this.spec.claudeRefreshLock && sig !== 0
          ? false
          : root(sig)
  }

  stdinEnded(): void {
    this.phase = 'stdin'
    this.stopStartedAt ||= performance.now()
    this.stdinDeadline = performance.now() + this.spec.stdinEndGraceMs
    this.send('stdin-end')
    this.backupAfter(this.spec.stdinEndGraceMs + this.spec.sigtermGraceMs)
  }

  term(brief = false): boolean {
    if (this.phase === 'reap') {
      return false
    }
    const grace = brief
      ? Math.min(PROVIDER_BRIEF_SIGTERM_GRACE_MS, this.spec.sigtermGraceMs)
      : this.spec.sigtermGraceMs
    if (this.phase === 'term') {
      if (brief && !this.briefSent) {
        this.briefSent = true
        this.termDeadline = Math.min(this.termDeadline, performance.now() + grace)
        this.send('term-brief')
        this.backupAfter(grace)
      }
      return false
    }
    this.phase = 'term'
    this.briefSent = brief
    this.stopStartedAt ||= performance.now()
    this.termDeadline = performance.now() + grace
    this.send(brief ? 'term-brief' : 'term')
    this.backupAfter(grace)
    return true
  }

  leaderExited(released: boolean): void {
    if (this.reaping) {
      return
    }
    if (!released) {
      this.forceReap()
      return
    }
    // The watcher knows whether TERM actually started, even if this event loop was delayed.
    this.send('leader-exit')
    this.backupAfter(this.spec.lifetime === 'one-shot' ? 0 : this.spec.sigtermGraceMs)
  }

  /** The watcher's owner-EOF ladder for a lost parent or watcher; without the watcher, this times TERM. */
  ownerLost(watcherConnected: boolean, term: () => void): void {
    if (this.phase === 'idle' && !(this.canEndStdin && this.spec.closeRequest === 'stdin-end')) {
      term()
      return
    }
    if (this.phase === 'idle') {
      this.stdinEnded()
    }
    if (this.phase === 'stdin' && !watcherConnected) {
      clearTimeout(this.watchdog)
      const wait = Math.max(0, this.stdinDeadline + this.refreshAllowanceMs - performance.now())
      this.watchdog = setTimeout(term, wait)
    } else if (this.phase === 'term' && !watcherConnected) {
      term()
      if (this.refreshAllowanceMs) {
        clearTimeout(this.watchdog)
        const wait = Math.max(0, this.termDeadline + this.refreshAllowanceMs - performance.now())
        this.watchdog = setTimeout(() => this.forceReap(true), wait)
      }
    }
  }

  reap(): void {
    this.complete()
    this.send('reap')
  }

  complete(): void {
    this.phase = 'reap'
    clearTimeout(this.watchdog)
  }

  private send(command: ProviderControlCommand): void {
    const control = this.control()
    if (!control?.destroyed && control?.writable) {
      control.write(`${command}\n`)
    }
  }

  private backupAfter(graceMs: number): void {
    clearTimeout(this.watchdog)
    const c = this.control()
    const reapMs = c?.writable && !c.destroyed ? PROVIDER_GROUP_REAP_TIMEOUT_MS : 0
    const wait = graceMs + this.remainingRefreshMs() + reapMs
    this.watchdog = setTimeout(() => this.forceReap(true), wait)
  }
}
