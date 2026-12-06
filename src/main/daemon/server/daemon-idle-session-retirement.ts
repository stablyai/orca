import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { TerminalHost } from '../terminal-host/terminal-host'
import { beginTerminalHostFencedTermination } from '../terminal-host/terminal-host-fenced-termination'
import type { DaemonServerOptions } from './daemon-server-options'

/** A session no client has watched for this long is leaked agent RAM, not resumable work (#58636). */
export const DEFAULT_IDLE_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000

const SWEEP_INTERVAL_MS = 10 * 60 * 1000

export class DaemonIdleSessionRetirement {
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private readonly unattachedSince = new Map<string, number>()

  constructor(
    private readonly deps: {
      host: TerminalHost
      log: DaemonFileLog
      retentionMs: number
    }
  ) {}

  start(): void {
    if (this.stopped || this.deps.retentionMs <= 0 || this.timer) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.sweep().finally(() => this.start())
    }, SWEEP_INTERVAL_MS)
    this.timer.unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = undefined
  }

  async sweep(): Promise<void> {
    const now = Date.now()
    const live = new Set<string>()
    for (const info of this.deps.host.listSessions()) {
      if (!info.isAlive) {
        continue
      }
      live.add(info.sessionId)
      if (this.deps.host.hasAttachedClients(info.sessionId)) {
        this.unattachedSince.delete(info.sessionId)
        continue
      }
      const since = this.unattachedSince.get(info.sessionId) ?? now
      this.unattachedSince.set(info.sessionId, since)
      if (now - since < this.deps.retentionMs || !info.incarnationId) {
        continue
      }
      await this.retire(info.sessionId, info.incarnationId, since, now)
    }
    for (const sessionId of this.unattachedSince.keys()) {
      if (!live.has(sessionId)) {
        this.unattachedSince.delete(sessionId)
      }
    }
  }

  private async retire(
    sessionId: string,
    expectedIncarnationId: string,
    unattachedSinceMs: number,
    now: number
  ): Promise<void> {
    // The retention bound, not an agent-owner claim, decides: claims outlive the client that
    // abandoned the session, and agent sessions cannot prove idleness to a fenced kill. A viewer
    // that reattaches still refuses on its own fence, and the incarnation fence never kills a
    // successor that replaced the abandoned session.
    const termination = beginTerminalHostFencedTermination(
      {
        id: sessionId,
        expectedIncarnationId,
        requireNoAgentOwner: false,
        requireUnattached: true
      },
      {
        ...this.deps.host.fencedTerminationState,
        kill: (id, options) => this.deps.host.kill(id, options)
      }
    )
    if (!termination.accepted) {
      return
    }
    const outcome = await termination.completion
    this.deps.log.log('session-auto-retired', {
      sessionId,
      unattachedMs: now - unattachedSinceMs,
      ...outcome
    })
  }
}

export function createDaemonIdleSessionRetirement(
  host: TerminalHost,
  log: DaemonFileLog,
  options: Pick<DaemonServerOptions, 'idleSessionRetentionMs'>
): DaemonIdleSessionRetirement {
  return new DaemonIdleSessionRetirement({
    host,
    log,
    retentionMs: options.idleSessionRetentionMs ?? DEFAULT_IDLE_SESSION_RETENTION_MS
  })
}
