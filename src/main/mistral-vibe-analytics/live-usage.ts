import { randomUUID } from 'node:crypto'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { VibeLedgerEvent, VibeLedgerBatch } from './types'

type Counts = { inputTokens: number; outputTokens: number; cachedInputTokens: number }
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
      this.timer = setTimeout(() => {
        this.timer = undefined
        void this.drain().catch(this.failed)
      }, 20)
      this.timer.unref?.()
    }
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
            if (attempt === 2) {
              throw error
            }
            await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
          }
        }
        this.queued.splice(0, events.length)
      }
    } finally {
      this.writing = undefined
    }
  }

  drain(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.writing) {
      return this.writing
    }
    if (this.queued.length === 0) {
      return Promise.resolve()
    }
    // Defer entry so even synchronous setup failures clear the published promise.
    this.writing = Promise.resolve().then(() => this.flush())
    return this.writing
  }
}
