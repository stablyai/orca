// Report RSS with readiness so the parent never needs a separate process to sample it.
export function readHelperReadyRssMb(): number | undefined {
  try {
    return Math.round(process.memoryUsage.rss() / 1024 ** 2)
  } catch {
    return undefined
  }
}
