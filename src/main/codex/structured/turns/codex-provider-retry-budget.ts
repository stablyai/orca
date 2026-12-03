import {
  readCodexErrorAdditionalDetails,
  readCodexErrorInfo,
  readCodexErrorMessage,
  readCodexErrorWillRetry
} from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

const PROVIDER_RETRY_BUDGET_MS = 10 * 60_000

type RetryError = { message: string; codexErrorInfo?: unknown }
type RetryWatch = {
  acquisitionGeneration: string
  token: symbol
  timer: ReturnType<typeof setTimeout>
  error: RetryError
}

function recoversProviderRetry(method: string, params: unknown): boolean {
  switch (method) {
    case 'item/started': {
      const { type } = readRecord(readRecord(params).item)
      return type !== 'userMessage' && type !== 'contextCompaction' && type !== 'subAgentActivity'
    }
    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta':
      return Boolean(readRecord(params).delta)
    case 'item/agentMessage/delta':
    case 'item/plan/delta':
    case 'turn/plan/updated':
      return true
    default:
      return false
  }
}

export class CodexProviderRetryBudget {
  private readonly watches = new Map<string, RetryWatch>()
  private readonly failedTurns = new Set<string>()
  private readonly pendingInterrupts = new Set<string>()
  private stopping = 0

  get interrupting(): boolean {
    return this.pendingInterrupts.size > 0
  }

  observe(input: {
    turnId: string
    method: string
    params: unknown
    liveGeneration: string | undefined
    observedAt: number | undefined
    active: boolean
    expire: (turnId: string, token: symbol) => void
    now: () => number
  }): void {
    const { turnId, method, params, liveGeneration, observedAt, active, expire, now } = input
    if (!liveGeneration || this.stopping || this.failedTurns.has(turnId)) {
      return
    }
    if (method === 'turn/completed' || recoversProviderRetry(method, params)) {
      this.clear(turnId)
      return
    }
    if (method !== 'error' || !active) {
      return
    }
    const existing = this.watches.get(turnId)
    if (!readCodexErrorWillRetry(params) && !existing) {
      return
    }
    const info = readCodexErrorInfo(params)
    const error = {
      message:
        readCodexErrorAdditionalDetails(params) ??
        readCodexErrorMessage(params) ??
        'Codex could not complete its request.',
      ...(info?.status === 429 || info?.error === 'usageLimitExceeded'
        ? { codexErrorInfo: 'usageLimitExceeded' }
        : info && info.error.length <= 128
          ? { codexErrorInfo: { [info.error]: { httpStatusCode: info.status } } }
          : {})
    }
    if (existing?.acquisitionGeneration === liveGeneration) {
      existing.error = error
      return
    }
    // A final error may update an existing retry, but only a live retry notice starts one.
    if (!readCodexErrorWillRetry(params)) {
      return
    }
    this.clear(turnId)
    const token = Symbol()
    const received = observedAt ?? now()
    const timer = setTimeout(
      () => expire(turnId, token),
      Math.max(0, received + PROVIDER_RETRY_BUDGET_MS - now())
    )
    timer.unref()
    this.watches.set(turnId, { token, timer, acquisitionGeneration: liveGeneration, error })
  }

  failure(turnId: string, token: unknown, acquisitionGeneration: string): RetryError | undefined {
    const watch = this.watches.get(turnId)
    if (
      !this.stopping &&
      watch &&
      watch.token === token &&
      watch.acquisitionGeneration === acquisitionGeneration
    ) {
      return watch.error
    }
    return undefined
  }

  failed(turnId: string): boolean {
    return this.failedTurns.has(turnId)
  }

  finalize(turnId: string): void {
    this.clear(turnId)
    this.pendingInterrupts.add(turnId)
    this.failedTurns.add(turnId)
    if (this.failedTurns.size > 32) {
      for (const oldest of this.failedTurns) {
        if (!this.pendingInterrupts.has(oldest)) {
          this.failedTurns.delete(oldest)
          break
        }
      }
    }
  }

  interruptEnded(turnId: string): void {
    this.pendingInterrupts.delete(turnId)
  }

  async stop<T>(interrupt: () => Promise<T>): Promise<T> {
    this.stopping++
    this.dispose()
    try {
      return await interrupt()
    } finally {
      this.stopping--
    }
  }

  dispose(): void {
    for (const turnId of this.watches.keys()) {
      this.clear(turnId)
    }
  }

  private clear(turnId: string): void {
    const watch = this.watches.get(turnId)
    if (watch) {
      clearTimeout(watch.timer)
      this.watches.delete(turnId)
    }
  }
}

export function withCodexRetryStop<T>(
  sessions: ReadonlyMap<string, CodexSession>,
  request: { sessionId: string; fence: number },
  interrupt: () => Promise<T>
): Promise<T> {
  const session = sessions.get(request.sessionId)
  if (session && !session.ended && session.fence === request.fence) {
    return (session.retryBudget ??= new CodexProviderRetryBudget()).stop(interrupt)
  }
  return interrupt()
}
