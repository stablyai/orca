export const BACKEND_IDLE_STOP_MS = 2 * 60_000

/** Schedules one-shot idle teardown when no renderer documents or control calls remain. */
export class BackendIdleStopTimer {
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly delayMs = BACKEND_IDLE_STOP_MS) {}

  schedule(onIdle: () => void): void {
    this.clear()
    this.timer = setTimeout(() => {
      this.timer = undefined
      onIdle()
    }, this.delayMs)
    this.timer.unref?.()
  }

  clear(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}
