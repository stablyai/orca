import {
  reportSocketDeadline,
  type SocketDeadlineKind
} from '../../diagnostics/connection/socket-deadline-suspension'
import { startSocketDeadlineClock } from '../connection/socket-deadline-clock'
import type { ConnectionLogEmitter } from '../../diagnostics/connection/connection-log-types'

export class RpcSocketDeadlineTimers {
  private pending: { kind: SocketDeadlineKind; timeoutMs: number; elapsedMs: () => number } | null =
    null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly args: {
      isPending: (kind: SocketDeadlineKind) => boolean
      getReconnectAttempt: () => number
      emitLog: ConnectionLogEmitter
      onExpired: () => void
    }
  ) {}

  expired(): boolean {
    return this.pending !== null && this.pending.elapsedMs() >= this.pending.timeoutMs
  }

  // Native timers can pause in background. Keep the original clock across repeated resumes.
  resume(maxWaitMs = Infinity): boolean {
    const deadline = this.pending
    if (!deadline) {
      return true
    }
    const { kind, timeoutMs, elapsedMs } = deadline
    const remainingMs = Math.min(timeoutMs - elapsedMs(), maxWaitMs)
    if (remainingMs <= 0) {
      return false
    }
    this.clearAll()
    this.arm(kind, timeoutMs, elapsedMs, remainingMs)
    return true
  }

  arm(
    kind: SocketDeadlineKind,
    timeoutMs: number,
    elapsedMs = startSocketDeadlineClock(),
    delayMs = timeoutMs
  ): void {
    const deadline = { kind, timeoutMs, elapsedMs }
    const scheduledExpiryMs = Math.min(timeoutMs, Math.ceil(elapsedMs() + delayMs))
    this.pending = deadline
    const timer = setTimeout(() => {
      if (this.pending !== deadline) {
        return
      }
      if (kind === 'connect') {
        this.connectTimer = null
      } else {
        this.handshakeTimer = null
      }
      if (!this.args.isPending(kind)) {
        return
      }
      reportSocketDeadline(
        {
          kind,
          elapsedMs: elapsedMs(),
          timeoutMs: scheduledExpiryMs,
          ...(kind === 'connect' ? { attempt: this.args.getReconnectAttempt() } : {})
        },
        this.args.emitLog,
        this.args.onExpired
      )
    }, delayMs)
    if (kind === 'connect') {
      this.connectTimer = timer
    } else {
      this.handshakeTimer = timer
    }
  }

  clearConnect(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
      this.pending = null
    }
  }

  clearHandshake(): void {
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
      this.pending = null
    }
  }

  clearAll(): void {
    this.clearConnect()
    this.clearHandshake()
  }
}
