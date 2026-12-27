const RATE_WINDOW_MS = 10_000
const MIN_RATE_SPAN_MS = 1_000

type ReceivedSample = { at: number; bytes: number }

export type DownloadTransferRate = {
  record: (at: number, bytes: number) => void
  bytesPerSecond: () => number | null
}

/** Average speed over the last ten seconds of arrivals; null until there is a second to average. */
export function createDownloadTransferRate(startedAt: number): DownloadTransferRate {
  let samples: ReceivedSample[] = [{ at: startedAt, bytes: 0 }]
  return {
    record: (at, bytes) => {
      samples.push({ at, bytes })
      // Why: keep one sample at or before the window start, so chunks slower than the window still have a span.
      const firstInside = samples.findIndex((sample) => sample.at > at - RATE_WINDOW_MS)
      samples = samples.slice(Math.max(0, firstInside - 1))
    },
    bytesPerSecond: () => {
      const first = samples[0]
      const last = samples.at(-1)
      if (!last || last.at - first.at < MIN_RATE_SPAN_MS || last.bytes <= first.bytes) {
        return null
      }
      return ((last.bytes - first.bytes) * 1000) / (last.at - first.at)
    }
  }
}

/** Elapsed time, e.g. "45s", "1m 15s", "2h 05m". */
export function formatDownloadElapsed(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000))
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? `${minutes}m ${padTwo(seconds % 60)}s`
    : `${Math.floor(minutes / 60)}h ${padTwo(minutes % 60)}m`
}

/** Estimated time left, rounded up and without seconds past a minute, e.g. "45s", "3m", "2h 05m". */
export function formatDownloadRemaining(remainingMs: number): string {
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000))
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.ceil(seconds / 60)
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${padTwo(minutes % 60)}m`
}

function padTwo(value: number): string {
  return value.toString().padStart(2, '0')
}
