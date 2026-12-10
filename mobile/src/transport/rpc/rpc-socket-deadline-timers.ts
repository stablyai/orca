import {
  reportSocketDeadline,
  type SocketDeadlineKind
} from '../../diagnostics/connection/socket-deadline-suspension'
import { startSocketDeadlineClock } from '../connection/socket-deadline-clock'
import type { ConnectionLogEmitter } from '../../diagnostics/connection/connection-log-types'

export class RpcSocketDeadlineTimers {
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

  arm(kind: SocketDeadlineKind, timeoutMs: number): void {
    const elapsedMs = startSocketDeadlineClock()
    const timer = setTimeout(() => {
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
          timeoutMs,
          ...(kind === 'connect' ? { attempt: this.args.getReconnectAttempt() } : {})
        },
        this.args.emitLog,
        this.args.onExpired
      )
    }, timeoutMs)
    if (kind === 'connect') {
      this.connectTimer = timer
    } else {
      this.handshakeTimer = timer
    }
  }

  clearConnect(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  clearHandshake(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = null
    }
  }

  clearAll(): void {
    this.clearConnect()
    this.clearHandshake()
  }
}
