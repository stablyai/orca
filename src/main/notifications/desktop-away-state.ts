import { DESKTOP_AWAY_SECONDS } from '../../shared/app-lifecycle/presence/desktop-away-threshold'

const SAMPLE_INTERVAL_MS = 5_000
// Wayland reports zero idle for five seconds. Leave two sampling intervals after that.
export const RECOVERY_WINDOW_MS = 3 * SAMPLE_INTERVAL_MS

export function startDesktopPresenceSampling(sample: () => void): () => void {
  const timer = setInterval(sample, SAMPLE_INTERVAL_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}

type IdleMonitor = {
  getSystemIdleState(threshold: number): string
  getSystemIdleTime(): number
}

export function warmDesktopIdleMonitor(monitor: IdleMonitor): void {
  if (process.platform === 'linux') {
    // Chromium 156 lazily sends ext_idle_notifier_v1.get_idle_notification(5000) without calling
    // connection_->Flush(); warming up before window creation lets first-window Wayland traffic flush it.
    try {
      monitor.getSystemIdleTime()
    } catch {
      // Best-effort warmup must never fail startup.
    }
  }
}

export function readDesktopAwayState(
  monitor: IdleMonitor,
  recentInputSeconds?: number
): boolean | undefined {
  try {
    const state = monitor.getSystemIdleState(DESKTOP_AWAY_SECONDS)
    if (state === 'locked' || state === 'idle') {
      return true
    }
    const idle = monitor.getSystemIdleTime()
    // Linux can report active with zero idle time indefinitely without an idle provider.
    if (
      recentInputSeconds !== undefined &&
      (state !== 'active' || (process.platform === 'linux' && idle === 0))
    ) {
      return undefined
    }
    const threshold = recentInputSeconds ?? DESKTOP_AWAY_SECONDS
    return Number.isFinite(idle) && idle >= 0 ? idle >= threshold : undefined
  } catch {
    // Unknown presence must not silence a phone.
    return undefined
  }
}
