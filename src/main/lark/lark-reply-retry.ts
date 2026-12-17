// Bounded exponential backoff for one Lark app's failed reply-outbox drain.
const RETRY_MAX_MS = 30_000

export function scheduleLarkReplyRetry(
  timers: Map<string, ReturnType<typeof setTimeout>>,
  attempts: Map<string, number>,
  baseMs: number,
  drain: () => Promise<void>,
  appId: string
): void {
  if (timers.has(appId)) {
    return
  }
  const attempt = attempts.get(appId) ?? 0
  attempts.set(appId, attempt + 1)
  const delayMs = Math.min(RETRY_MAX_MS, baseMs * 2 ** attempt)
  const timer = setTimeout(() => {
    timers.delete(appId)
    void drain()
  }, delayMs)
  timer.unref?.()
  timers.set(appId, timer)
}
