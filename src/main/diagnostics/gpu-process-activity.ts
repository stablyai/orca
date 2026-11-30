// Counters only; long-frame captures read them on demand so no polling is needed.
const activity = {
  infoUpdates: 0,
  lastInfoUpdateAt: null as number | null,
  crashes: 0,
  lastCrashAt: null as number | null
}

export function noteGpuInfoUpdate(): void {
  activity.infoUpdates += 1
  activity.lastInfoUpdateAt = Date.now()
}

export function noteGpuProcessGone(): void {
  activity.crashes += 1
  activity.lastCrashAt = Date.now()
}

export function readGpuProcessActivity(): typeof activity {
  return { ...activity }
}
