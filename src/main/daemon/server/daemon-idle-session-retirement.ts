import { performance } from 'node:perf_hooks'
import { getActiveRustPtyHostClient } from '../../pty/rust-pty-host/pty-backend'
import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { TerminalHost } from '../terminal-host/terminal-host'
import { beginTerminalHostFencedTermination } from '../terminal-host/terminal-host-fenced-termination'
import type { DaemonServerOptions } from './daemon-server-options'
import type { DaemonSessionAttachments } from './daemon-session-attachments'

/** A session no client has watched for this long is leaked agent RAM, not resumable work (#58636). */
export const DEFAULT_IDLE_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000

const SWEEP_INTERVAL_MS = 10 * 60 * 1000

type UnattachedRecord = { since: number; incarnationId: string }

export class DaemonIdleSessionRetirement {
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private readonly unattached = new Map<string, UnattachedRecord>()

  constructor(
    private readonly deps: {
      host: TerminalHost
      attachments: Pick<DaemonSessionAttachments, 'lastAttachAt'>
      log: DaemonFileLog
      retentionMs: number
      now?: () => number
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
    if (this.deps.retentionMs <= 0 || rustHostHandoverPrepared()) {
      return
    }
    const now = this.deps.now?.() ?? performance.now()
    const live = new Set<string>()
    for (const info of this.deps.host.listSessions()) {
      if (!info.isAlive || !info.incarnationId) {
        continue
      }
      const { sessionId, incarnationId } = info
      live.add(sessionId)
      if (this.deps.host.hasAttachedClients(sessionId)) {
        this.unattached.delete(sessionId)
        continue
      }
      const previous = this.unattached.get(sessionId)
      // A successor incarnation starts its own retention; so does a viewer that reattached and
      // left again between sweeps, which only the attach timestamp can prove.
      let since = now
      if (previous?.incarnationId === incarnationId) {
        const attachedAt = this.deps.attachments.lastAttachAt(sessionId)
        if (attachedAt === undefined || attachedAt <= previous.since) {
          since = previous.since
        }
      }
      this.unattached.set(sessionId, { since, incarnationId })
      if (now - since < this.deps.retentionMs) {
        continue
      }
      await this.retire(sessionId, incarnationId, since, now)
    }
    for (const sessionId of this.unattached.keys()) {
      if (!live.has(sessionId)) {
        this.unattached.delete(sessionId)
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

/** A prepared handover means a successor may be adopting these PTYs right now. */
function rustHostHandoverPrepared(): boolean {
  const rustHost = getActiveRustPtyHostClient()
  return rustHost !== null && rustHost.isDetachedHost && rustHost.isHandoverPrepared
}

export function createIdleRetirement(
  host: TerminalHost,
  attachments: Pick<DaemonSessionAttachments, 'lastAttachAt'>,
  log: DaemonFileLog,
  options: Pick<DaemonServerOptions, 'idleSessionRetentionMs'>
): DaemonIdleSessionRetirement {
  return new DaemonIdleSessionRetirement({
    host,
    attachments,
    log,
    retentionMs: options.idleSessionRetentionMs ?? DEFAULT_IDLE_SESSION_RETENTION_MS
  })
}
