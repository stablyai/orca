/** In-flight Refresh and Stop scans, counted per host so one cannot clear the other. */
export type PortRefreshBusy = ReadonlyMap<string, number>

export function adjustPortRefreshBusy(
  busy: PortRefreshBusy,
  scanKey: string,
  delta: 1 | -1
): PortRefreshBusy {
  const count = busy.get(scanKey) ?? 0
  const nextCount = count + delta
  if (nextCount <= 0) {
    if (count === 0) {
      return busy
    }
    const next = new Map(busy)
    next.delete(scanKey)
    return next
  }
  const next = new Map(busy)
  next.set(scanKey, nextCount)
  return next
}

/** True only while this host has a Refresh or a post-stop scan still running. */
export function isScanRefreshBusy(busy: PortRefreshBusy, scanKey: string | null): boolean {
  return scanKey !== null && (busy.get(scanKey) ?? 0) > 0
}
