import type { FrameMainWindowState } from '../../shared/diagnostics/frame-window-state'

type GpuProcessActivity = FrameMainWindowState['gpu']

// Counters only; long-frame captures read them on demand so no polling is needed.
const activity: GpuProcessActivity = {
  infoUpdates: 0,
  lastInfoUpdateAt: null,
  crashes: 0,
  lastCrashAt: null
}

export function noteGpuInfoUpdate(): void {
  activity.infoUpdates += 1
  activity.lastInfoUpdateAt = Date.now()
}

export function noteGpuProcessGone(): void {
  activity.crashes += 1
  activity.lastCrashAt = Date.now()
}

export function readGpuProcessActivity(): GpuProcessActivity {
  return { ...activity }
}
