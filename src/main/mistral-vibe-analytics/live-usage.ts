import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { isRetryableVibeLedgerError } from './ledger-write-error'
import type { VibeLedgerEvent, VibeLedgerBatch } from './types'

type Counts = { inputTokens: number; outputTokens: number; cachedInputTokens: number }
const CLOSE_WAIT_MS = 5_000
const zero: Counts = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }

type Append = (batch: VibeLedgerBatch) => Promise<[string, string][]>
async function appendOnWorker(batch: VibeLedgerBatch) {
  const { appendVibeUsageViaWorker } = await import('../usage/scan-worker/usage-scan-worker-spawn')
  return appendVibeUsageViaWorker(batch)
}

export class VibeLiveUsage {
  private readonly openedAt = performance.timeOrigin + performance.now()
  private readonly latest = new Map<string, Counts>()
  private readonly heads = new Map<string, string>()
  private readonly queued: VibeLedgerBatch['events'] = []
  private writing?: Promise<void>
  private disposal?: Promise<void>
  private retryUntil = Infinity
  private permanentFailure?: Error
  private retryDelayMs = 250
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly home: string,
    private readonly failed: (error: unknown) => void,
    private readonly append: Append = appendOnWorker,
    private readonly userData: () => string = () => getAppEnvironment().getPath('userData')
  ) {}

  seed(sessionId: string, counts: Counts, source: 'snapshot' | 'rewind' = 'snapshot'): void {
    const previous = source === 'rewind' ? zero : (this.latest.get(sessionId) ?? zero)
    this.latest.set(sessionId, {
      inputTokens: Math.max(previous.inputTokens, counts.inputTokens),
      outputTokens: Math.max(previous.outputTokens, counts.outputTokens),
      cachedInputTokens: Math.max(previous.cachedInputTokens, counts.cachedInputTokens)
    })
  }

  record(input: {
    sessionId: string
    turnId: string
    model: string | null
    cwd: string | null
    at: number
    counts: Counts
  }): void {
    if (this.disposal || this.permanentFailure) {
      return
    }
    const previous = this.latest.get(input.sessionId) ?? zero
    if (
      input.counts.inputTokens < previous.inputTokens ||
      input.counts.outputTokens < previous.outputTokens
    ) {
      return
    }
    this.latest.set(input.sessionId, input.counts)
    const inputTokens = Math.max(0, input.counts.inputTokens - previous.inputTokens)
    const outputTokens = Math.max(0, input.counts.outputTokens - previous.outputTokens)
    if (inputTokens + outputTokens === 0) {
      return
    }
    const cachedInputTokens = Math.min(
      inputTokens,
      Math.max(0, input.counts.cachedInputTokens - previous.cachedInputTokens)
    )
    // Cumulative counters identify a billing observation across reconnects and repeated snapshots.
    const eventKey = `${input.sessionId}:${input.turnId}:${input.counts.inputTokens}:${input.counts.outputTokens}`
    const event: VibeLedgerEvent = {
      sessionId: input.sessionId,
      turnId: input.turnId,
      eventKey,
      timestamp: new Date(input.at).toISOString(),
      cwd: input.cwd,
      model: input.model,
      previousCounts: previous,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      reasoningOutputTokens: 0,
      totalTokens: inputTokens + outputTokens
    }
    this.queued.push({
      ...event,
      token: randomUUID(),
      receivedAt: performance.timeOrigin + performance.now()
    })
    if (!this.timer && !this.writing) {
      this.schedule(20)
    }
  }

  private schedule(waitMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.drain().catch((error: unknown) => {
        if (!this.disposal) {
          this.failed(error)
        }
      })
    }, waitMs)
    this.timer.unref?.()
  }

  private async flush(): Promise<void> {
    try {
      while (this.queued.length) {
        const events = this.queued.slice(0, 512)
        const heads: [string, string][] = []
        for (const id of new Set(events.map((event) => event.sessionId))) {
          const head = this.heads.get(id)
          if (head) {
            heads.push([id, head])
          }
        }
        const batch = {
          userData: this.userData(),
          home: this.home,
          events,
          openedAt: this.openedAt,
          heads
        }
        for (let attempt = 0; ; attempt++) {
          try {
            for (const [id, head] of await this.append(batch)) {
              this.heads.set(id, head)
            }
            break
          } catch (error) {
            const waitMs = 50 * (attempt + 1)
            if (
              attempt === 2 ||
              performance.now() + waitMs >= this.retryUntil ||
              !isRetryableVibeLedgerError(error)
            ) {
              throw error
            }
            await new Promise((resolve) => setTimeout(resolve, waitMs))
            if (performance.now() >= this.retryUntil) {
              throw error
            }
          }
        }
        this.queued.splice(0, events.length)
        this.retryDelayMs = 250
      }
    } catch (error) {
      if (!isRetryableVibeLedgerError(error)) {
        this.permanentFailure = error instanceof Error ? error : new Error(String(error))
      } else if (!this.disposal) {
        this.schedule(this.retryDelayMs)
        this.retryDelayMs = Math.min(this.retryDelayMs * 2, 30_000)
      }
      throw error
    } finally {
      this.writing = undefined
    }
  }

  drain(): Promise<void> {
    if (this.disposal) {
      return this.disposal
    }
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.writing) {
      return this.writing
    }
    if (this.permanentFailure) {
      return Promise.reject(this.permanentFailure)
    }
    if (this.queued.length === 0) {
      return Promise.resolve()
    }
    // Defer entry so even synchronous setup failures clear the published promise.
    this.writing = Promise.resolve().then(() => this.flush())
    return this.writing
  }

  dispose(): Promise<void> {
    // An in-flight commit retains its batch even when chat close reaches its deadline.
    if (this.disposal) {
      return this.disposal
    }
    this.retryUntil = performance.now() + CLOSE_WAIT_MS
    this.disposal = withTimeout(
      this.drain().then(
        () => true,
        (error: unknown) => {
          this.failed(error)
          return true
        }
      ),
      CLOSE_WAIT_MS,
      false
    ).then((finished) => {
      if (!finished) {
        this.failed(new Error('Vibe usage write still pending at connection close'))
      }
    })
    return this.disposal
  }
}
