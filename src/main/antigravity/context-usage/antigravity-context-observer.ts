import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type {
  AcpContextObserver,
  AcpContextObserverFactory
} from '../../acp/timeline/acp-context-observer'
import type { AntigravityContextRead } from '../../foreign-sqlite-readers/antigravity-context-result'
import { readAntigravityContextFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  antigravityConversationDbPath,
  resolveAntigravityBrainDir
} from '../antigravity-brain-paths'

type Target = {
  total: number
  at: number
  started: number
  attempt: number
  deliver: (usage?: AgentSessionContextUsage) => void
}

const ATTEMPTS_MS = [0, 30, 80, 200, 500]

function report(
  read: Extract<AntigravityContextRead, { status: 'ok' }>,
  capturedAt: number
): AgentSessionContextUsage {
  const { input, cacheRead, windowTokens, groups } = read
  const usedTokens = input + cacheRead
  return {
    window: { tokens: windowTokens, capturedAt },
    used: {
      kind: 'report',
      model: 'unknown',
      usedTokens,
      windowTokens,
      percentage: (usedTokens / windowTokens) * 100,
      categories: groups ?? [],
      breakdownEstimated: true,
      capturedAt
    },
    lastRequest:
      usedTokens > 0
        ? { kind: 'measured', cacheReadTokens: cacheRead, freshInputTokens: input, capturedAt }
        : { kind: 'unknown', capturedAt }
  }
}

export class AntigravityContextObserver implements AcpContextObserver {
  private target?: Target
  private reading = false
  private retry?: ReturnType<typeof setTimeout>
  private readonly windows = new Map<string, number>()
  private model?: string
  private lastFailure?: 'drift' | 'missing'
  private failures = 0

  constructor(
    private readonly read: () => Promise<AntigravityContextRead>,
    private readonly now: () => number
  ) {}

  get healthy(): boolean {
    return this.failures < 3
  }

  get windowTokens(): number | undefined {
    return this.model ? this.windows.get(this.model) : undefined
  }

  request(total: number, at: number, deliver: Target['deliver']): void {
    this.cancel()
    this.target = { total, at, started: this.now(), attempt: 0, deliver }
    void this.poll()
  }

  cancel(): void {
    clearTimeout(this.retry)
    this.target = undefined
  }

  private async poll(): Promise<void> {
    const target = this.target
    if (this.reading || !target) {
      return
    }
    this.reading = true
    let read: AntigravityContextRead
    try {
      read = await this.read()
    } catch {
      read = { status: 'unavailable' }
    } finally {
      this.reading = false
    }
    if (target !== this.target) {
      // A new usage_update can arrive while SQLite is still serving the previous one.
      void this.poll()
      return
    }
    if (read.status === 'ok' && read.total === target.total) {
      this.observeHealth(read)
      this.model = read.model
      this.windows.set(read.model, read.windowTokens)
      this.target = undefined
      target.deliver(report(read, target.at))
      return
    }
    const next = ATTEMPTS_MS[++target.attempt]
    if (read.status === 'drift' || next === undefined) {
      this.observeHealth(read)
      this.target = undefined
      target.deliver()
      return
    }
    this.retry = setTimeout(() => void this.poll(), Math.max(0, target.started + next - this.now()))
    this.retry.unref()
  }

  /** Once per usage update: a new chat's database may appear between retries. */
  private observeHealth(read: AntigravityContextRead): void {
    const reason =
      read.status === 'drift'
        ? 'drift'
        : read.status === 'unavailable' && read.missing
          ? 'missing'
          : undefined
    this.failures = reason ? (reason === this.lastFailure ? this.failures + 1 : 1) : 0
    this.lastFailure = reason
    if (!this.healthy) {
      console.warn(
        `Antigravity context reader disabled for this session after repeated ${reason} results`
      )
    }
  }
}

export const observeAntigravityContextUsage: AcpContextObserverFactory = ({
  launch,
  providerSessionId,
  now
}) => {
  const path = antigravityConversationDbPath(resolveAntigravityBrainDir(launch), providerSessionId)
  return path
    ? new AntigravityContextObserver(() => readAntigravityContextFromWorker(path), now)
    : null
}
