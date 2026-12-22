// Per-app monthly API quota (99991403) pause and backoff (1h -> 2h -> 4h -> 6h) for LarkHttpTransport.
export const LARK_QUOTA_EXCEEDED_CODE = 99991403
const QUOTA_PAUSE_LADDER_MS = [1, 2, 4, 6].map((h) => h * 60 * 60 * 1_000)

export class LarkQuotaPausedError extends Error {
  readonly code = LARK_QUOTA_EXCEEDED_CODE
  constructor(readonly resumeAt: number) {
    super(`Lark API paused for monthly quota until ${new Date(resumeAt).toISOString()}`)
  }
}

export const isLarkQuotaExceededError = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === LARK_QUOTA_EXCEEDED_CODE

export class LarkQuotaPause {
  private pausedUntil = 0
  private attempts = 0
  private generation = 0
  private progress?: LarkQuotaPause

  constructor(
    private readonly appId: string,
    private readonly now: () => number
  ) {}

  delayMs(): number | null {
    const remaining = this.pausedUntil - this.now()
    return remaining > 0 ? remaining : null
  }

  async run<T>(work: () => Promise<T>, progress = false): Promise<T> {
    if (this.delayMs() !== null) {
      throw new LarkQuotaPausedError(this.pausedUntil)
    }
    // Progress honors the delivery pause, but only a delivery refusal can start it.
    if (progress) {
      this.progress ??= new LarkQuotaPause(this.appId, this.now)
      return this.progress.run(work)
    }
    const gen = this.generation
    try {
      const result = await work()
      if (this.generation === gen) {
        this.attempts = 0
      }
      return result
    } catch (error) {
      if (isLarkQuotaExceededError(error)) {
        this.recordRefusal()
      }
      throw error
    }
  }

  private recordRefusal(): void {
    const nowMs = this.now()
    if (nowMs < this.pausedUntil) {
      return
    }
    const delayMs =
      QUOTA_PAUSE_LADDER_MS[Math.min(this.attempts, QUOTA_PAUSE_LADDER_MS.length - 1)]!
    const resumeAt = nowMs + delayMs
    this.attempts += 1
    this.pausedUntil = resumeAt
    this.generation += 1
    console.warn('[lark] Feishu/Lark monthly API quota exceeded; pausing sends', {
      appId: this.appId,
      code: LARK_QUOTA_EXCEEDED_CODE,
      resumeAt: new Date(resumeAt).toISOString()
    })
  }
}
