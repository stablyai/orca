// Per-app monthly API quota (99991403) pause and growing backoff (1h -> 2h -> 4h -> 6h) for Feishu/Lark.
import { LARK_QUOTA_EXCEEDED_CODE } from './lark-http-transport'

const QUOTA_PAUSE_LADDER_MS = [1, 2, 4, 6].map((h) => h * 60 * 60 * 1_000)

export class LarkQuotaPause {
  private readonly pausedUntil = new Map<string, number>()
  private readonly attempts = new Map<string, number>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly getNow?: () => number) {}

  private now = (): number => this.getNow?.() ?? Date.now()

  isPaused(appId: string): boolean {
    const until = this.pausedUntil.get(appId)
    if (until !== undefined && this.now() < until) {
      return true
    }
    this.pausedUntil.delete(appId)
    return false
  }

  noteSendSucceeded(appId: string): void {
    this.attempts.delete(appId)
    this.pausedUntil.delete(appId)
  }

  pause(appId: string, onResume: () => void): void {
    if (this.isPaused(appId)) {
      return
    }
    const attempt = this.attempts.get(appId) ?? 0
    const delayMs = QUOTA_PAUSE_LADDER_MS[Math.min(attempt, QUOTA_PAUSE_LADDER_MS.length - 1)]!
    const resumeAt = this.now() + delayMs
    this.attempts.set(appId, attempt + 1)
    this.pausedUntil.set(appId, resumeAt)
    clearTimeout(this.timers.get(appId))
    const timer = setTimeout(() => {
      this.timers.delete(appId)
      this.pausedUntil.delete(appId)
      onResume()
    }, delayMs)
    timer.unref?.()
    this.timers.set(appId, timer)
    console.warn('[lark-bridge] Feishu/Lark monthly API quota exceeded; pausing sends', {
      appId,
      code: LARK_QUOTA_EXCEEDED_CODE,
      resumeAt: new Date(resumeAt).toISOString()
    })
  }

  clearApp(appId: string): void {
    clearTimeout(this.timers.get(appId))
    this.timers.delete(appId)
    this.pausedUntil.delete(appId)
    this.attempts.delete(appId)
  }

  stop(): void {
    this.timers.forEach((timer) => clearTimeout(timer))
    this.timers.clear()
    this.pausedUntil.clear()
    this.attempts.clear()
  }
}
