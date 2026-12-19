export type ReconnectMonitorOptions<Result> = {
  probe: () => Promise<Result>
  /** Names what is unreachable in a result; empty means all is well. */
  offline: (result: Result) => string[]
  onResult?: (result: Result) => void | Promise<void>
  steadyMs?: number
  minMs?: number
  /** Bounds how long a restarted service waits to be noticed. */
  maxMs?: number
}

/** Probes on a steady beat, and with exponential backoff while something is offline. */
export function createReconnectMonitor<Result>(options: ReconnectMonitorOptions<Result>) {
  const { probe, offline, onResult, steadyMs = 15_000, minMs = 1000, maxMs = 6000 } = options
  let down: string[] = []
  let failures = 0
  let timer: NodeJS.Timeout | undefined
  let running: Promise<void> | undefined
  let stopped = false

  async function run(): Promise<void> {
    clearTimeout(timer)
    try {
      const result = await probe()
      down = offline(result)
      await onResult?.(result)
    } catch {
      // The last verdict stands until a probe answers.
    }
    failures = down.length > 0 ? failures + 1 : 0
    if (!stopped) {
      const delay = failures > 0 ? Math.min(minMs * 2 ** (failures - 1), maxMs) : steadyMs
      timer = setTimeout(() => void check(), delay)
      timer.unref?.()
    }
  }

  /** Probes now; callers share a probe already in flight. */
  function check(): Promise<void> {
    running ??= run().finally(() => {
      running = undefined
    })
    return running
  }

  return {
    check,
    offline: (): string[] => down,
    stop(): void {
      stopped = true
      clearTimeout(timer)
    }
  }
}
