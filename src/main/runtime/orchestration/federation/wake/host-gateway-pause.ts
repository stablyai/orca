import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  addGatewayPause,
  confirmGatewayPause,
  hasConfirmedGatewayPause,
  hasOpenWakeHoldOnPty,
  listGatewayPauses,
  removeGatewayPause
} from '../../db/federation/gateway-pause-store'
import { listFreezableDispatches } from '../../db/federation/wake-hold-store'
import { withDispatchSignalLock } from './dispatch-signal-lock'

/** A check every 5 s after the previous one ended, each waiting up to 3 s: three failed checks pause
 *  work 15 to 25 s after the credential gateway went away. */
const GATEWAY_CHECK_MS = 5_000
/** Consecutive failed checks before work pauses: one slow answer pauses nothing. */
const GATEWAY_FAILURES_TO_PAUSE = 3
/** Consecutive good checks before paused work resumes, so a flapping link does not stop and start it. */
const GATEWAY_SUCCESSES_TO_RESUME = 2

export type HostGatewayPauseDeps = {
  db: () => OrchestrationDb | null
  /** True when the coordinator's gateway answers its health route. */
  gatewayAnswers: () => Promise<boolean>
  resolvePty: (handle: string) => string | null
  /** true delivered, false not, null/undefined when the PTY layer cannot tell. */
  signalPty: (
    ptyId: string,
    signal: 'SIGSTOP' | 'SIGCONT'
  ) => Promise<boolean | null | undefined | void>
  now?: () => number
}

/** A worker host has no route but the coordinator's gateway. When the credential gateway stops answering, the work
 *  remote homes run here is paused (it could only fail its model and git calls) and resumed by the host
 *  itself once the credential gateway is back. A PTY that also has an open wake hold stays frozen for its home. */
export class HostGatewayPause {
  private timer: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private successes = 0
  private unsupportedNoted = false

  constructor(private readonly deps: HostGatewayPauseDeps) {}

  start(): void {
    if (!this.timer) {
      this.schedule()
    }
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** With no gateway configured: releases persisted pauses, retrying every check until none is left. */
  drain(): void {
    if (this.timer) {
      return
    }
    const attempt = (): void => {
      void this.resumeAll()
        .then(() => {
          const db = this.deps.db()
          return db !== null && listGatewayPauses(db).length > 0
        })
        // A database closed meanwhile (shutdown) leaves nothing to drain here.
        .catch(() => false)
        .then((more) => {
          if (more) {
            this.timer = setTimeout(attempt, GATEWAY_CHECK_MS)
            this.timer.unref?.()
          } else {
            this.timer = null
          }
        })
    }
    attempt()
  }

  /** Only a stop the PTY confirmed counts; a pending one may not have reached the agent. */
  get paused(): boolean {
    const db = this.deps.db()
    return db ? hasConfirmedGatewayPause(db) : false
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      void this.check()
        .catch((error: unknown) => console.warn('[orchestration] Gateway check failed:', error))
        .finally(() => {
          if (this.timer) {
            this.schedule()
          }
        })
    }, GATEWAY_CHECK_MS)
    this.timer.unref?.()
  }

  async check(): Promise<void> {
    const answers = await this.deps.gatewayAnswers().catch(() => false)
    this.failures = answers ? 0 : this.failures + 1
    this.successes = answers ? this.successes + 1 : 0
    if (answers && this.successes >= GATEWAY_SUCCESSES_TO_RESUME) {
      await this.resumeAll()
    } else if (this.failures >= GATEWAY_FAILURES_TO_PAUSE) {
      await this.pauseAll()
    }
  }

  private async pauseAll(): Promise<void> {
    const db = this.deps.db()
    // Windows has no process stop, so its work is not paused and its calls fail instead.
    if (process.platform === 'win32') {
      if (!this.unsupportedNoted) {
        this.unsupportedNoted = true
        console.warn(
          '[orchestration] The credential gateway stopped answering; pausing agents is unsupported on Windows, so they keep running and their model and git calls fail.'
        )
      }
      return
    }
    if (!db) {
      return
    }
    const pausedAt = new Date(this.deps.now?.() ?? Date.now()).toISOString()
    for (const work of listFreezableDispatches(db)) {
      const ptyId = this.deps.resolvePty(work.terminalHandle)
      if (!ptyId) {
        continue
      }
      // The PTY the pause records is the one stopped, and later the one resumed.
      await withDispatchSignalLock(work.dispatchId, async () => {
        // Pending until the PTY confirms the stop; a later check sends it again.
        const pause = addGatewayPause(db, { dispatchId: work.dispatchId, ptyId, pausedAt })
        const applied = await this.deps.signalPty(pause.ptyId, 'SIGSTOP')
        if (applied === true) {
          confirmGatewayPause(db, work.dispatchId)
        } else {
          console.warn(
            `[orchestration] Pausing ${work.dispatchId} was not confirmed by its terminal; it stays pending.`
          )
        }
      }).catch((error: unknown) => {
        console.warn(
          `[orchestration] Pausing ${work.dispatchId} without the credential gateway failed:`,
          error
        )
      })
    }
  }

  /** Resumes every paused agent, except one a wake hold still keeps frozen for its home. Also run once
   *  at start on a host with no gateway configured, so pauses from an earlier configuration end. */
  async resumeAll(): Promise<void> {
    const db = this.deps.db()
    if (!db) {
      return
    }
    for (const pause of listGatewayPausesSafely(db)) {
      await withDispatchSignalLock(pause.dispatchId, async () => {
        if (!hasOpenWakeHoldOnPty(db, pause.ptyId)) {
          await this.deps.signalPty(pause.ptyId, 'SIGCONT')
        }
        removeGatewayPause(db, pause.dispatchId)
      }).catch((error: unknown) => {
        console.warn(
          `[orchestration] Resuming ${pause.dispatchId} after the credential gateway failed:`,
          error
        )
      })
    }
  }
}

function listGatewayPausesSafely(db: OrchestrationDb): ReturnType<typeof listGatewayPauses> {
  try {
    return listGatewayPauses(db)
  } catch {
    return []
  }
}
