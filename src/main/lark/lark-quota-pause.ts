// Per-app monthly API quota (99991403) pause and backoff (1h -> 2h -> 4h -> 6h) for LarkHttpTransport.
export const LARK_QUOTA_EXCEEDED_CODE = 99991403
const QUOTA_PAUSE_LADDER_MS = [1, 2, 4, 6].map((h) => h * 60 * 60 * 1_000)

export type LarkQuotaPauseWindow = { resumeAt: number; delayMs: number }

export class LarkQuotaPausedError extends Error {
  readonly code = LARK_QUOTA_EXCEEDED_CODE
  readonly path: string

  constructor(
    readonly appId: string,
    path: string,
    readonly resumeAt: number
  ) {
    const cleanPath = path.split('?')[0] ?? path
    super(
      `Lark API paused for monthly quota on ${cleanPath} until ${new Date(resumeAt).toISOString()}`
    )
    this.name = 'LarkQuotaPausedError'
    this.path = cleanPath
  }
}

export class LarkQuotaPause {
  private pausedUntil = 0
  private attempts = 0
  private generation = 0

  constructor(
    private readonly appId: string,
    private readonly now: () => number
  ) {}

  active(): LarkQuotaPauseWindow | null {
    const delayMs = this.pausedUntil - this.now()
    return delayMs > 0 ? { resumeAt: this.pausedUntil, delayMs } : null
  }

  async run<T>(
    path: string,
    work: () => Promise<T>,
    isQuotaRefusal: (error: unknown) => boolean
  ): Promise<T> {
    const paused = this.active()
    if (paused) {
      throw new LarkQuotaPausedError(this.appId, path, paused.resumeAt)
    }
    const startedGen = this.generation
    try {
      const result = await work()
      // Only reset backoff if no refusal occurred since this request started.
      if (this.generation === startedGen && this.attempts > 0) {
        this.attempts = 0
      }
      return result
    } catch (error) {
      if (isQuotaRefusal(error) && !(error instanceof LarkQuotaPausedError)) {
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
