import type { PromptResponse } from '../generated/acp-protocol.generated'
import { AcpAgentError, AcpCompactionExitUnprovenError } from '../transport/acp-errors'
import type { AcpEarlierPromptAnswer } from './acp-structured-turn-settlement'
import { errorMessage } from '../../../shared/errors/error-message'

/** Tracks a side-channel compaction's abort handle, exit proof, and retryable close across Stop and teardown. */
export class AcpSideChannelCompaction {
  private controller: AbortController | null = null
  private closing: Promise<boolean> | null = null
  private retryClose: (() => Promise<boolean>) | null = null

  /** True when a helper is running, closing, or left with an unproven exit. */
  needsClose(): boolean {
    return this.controller !== null || this.closing !== null || this.retryClose !== null
  }

  /** Aborts an in-flight side-channel compaction; returns true when one was active. */
  abort(): boolean {
    if (!this.controller) {
      return false
    }
    this.controller.abort()
    return true
  }

  /** Aborts any active helper or retries an unproven close; returns null when nothing needs closing. */
  close(): Promise<boolean> | null {
    this.controller?.abort()
    if (this.closing) {
      return this.closing
    }
    const retry = this.retryClose
    if (!retry) {
      return null
    }
    const attempt = retry()
      .catch(() => false)
      .then((proven) => {
        if (proven && this.retryClose === retry) {
          this.retryClose = null
        }
        return proven
      })
    this.closing = attempt
    void attempt.finally(() => {
      if (this.closing === attempt) {
        this.closing = null
      }
    })
    return attempt
  }

  start(
    run: ((signal: AbortSignal) => Promise<void>) | undefined
  ): AcpEarlierPromptAnswer | undefined {
    if (!run) {
      return undefined
    }
    return () => {
      const controller = new AbortController()
      this.controller = controller
      let exitProven = true
      const done = (async (): Promise<PromptResponse> => {
        try {
          await run(controller.signal)
          return { stopReason: 'end_turn' }
        } catch (error) {
          if (error instanceof AcpCompactionExitUnprovenError) {
            exitProven = false
            this.retryClose = error.retryClose ?? (async () => false)
            throw error
          }
          if (controller.signal.aborted && error === controller.signal.reason) {
            return { stopReason: 'cancelled' }
          }
          throw error instanceof AcpAgentError
            ? error
            : new AcpAgentError(-32603, errorMessage(error))
        } finally {
          // Clear before handing off to turn settlement so a newly started prompt is never targeted here.
          if (this.controller === controller) {
            this.controller = null
          }
        }
      })()
      const closed = done.then(
        () => true,
        () => exitProven
      )
      this.closing = closed
      void closed.finally(() => {
        if (this.closing === closed) {
          this.closing = null
        }
      })
      return done
    }
  }
}

/** Tracks side-channel compaction handles that outlive an ACP child's removal from the session map. */
export class AcpRetiringCompactions {
  private readonly handles = new Map<string, Set<AcpSideChannelCompaction>>()

  keys(): IterableIterator<string> {
    return this.handles.keys()
  }

  has(sessionId: string): boolean {
    const entries = this.handles.get(sessionId)
    return entries !== undefined && entries.size > 0
  }

  track(sessionId: string, compaction: AcpSideChannelCompaction | null | undefined): void {
    if (!compaction?.needsClose()) {
      return
    }
    let entries = this.handles.get(sessionId)
    if (!entries) {
      entries = new Set()
      this.handles.set(sessionId, entries)
    }
    if (entries.has(compaction)) {
      return
    }
    entries.add(compaction)
    const closing = compaction.close()
    if (closing) {
      void closing.then((proven) => {
        if (proven) {
          this.drop(sessionId, compaction)
        }
      })
    }
  }

  async drain(sessionId: string, live?: AcpSideChannelCompaction | null): Promise<boolean> {
    if (live?.needsClose()) {
      this.track(sessionId, live)
    }
    const entries = this.handles.get(sessionId)
    if (!entries || entries.size === 0) {
      return true
    }
    let allProven = true
    for (const compaction of Array.from(entries)) {
      const closing = compaction.close()
      const proven = closing ? await closing : true
      if (proven) {
        this.drop(sessionId, compaction)
      } else {
        allProven = false
      }
    }
    return allProven
  }

  /** Returns true when finish must wait for an active or unproven compaction helper. */
  deferFinish(
    sessionId: string,
    live: AcpSideChannelCompaction | null | undefined,
    onDrained: () => void
  ): boolean {
    const tracked = this.has(sessionId)
    if (!tracked && !live?.needsClose()) {
      return false
    }
    if (!tracked && live) {
      void this.drain(sessionId, live).then((proven) => {
        if (proven) {
          onDrained()
        }
      })
    }
    return true
  }

  private drop(sessionId: string, compaction: AcpSideChannelCompaction): void {
    const entries = this.handles.get(sessionId)
    if (!entries) {
      return
    }
    entries.delete(compaction)
    if (entries.size === 0) {
      this.handles.delete(sessionId)
    }
  }
}
