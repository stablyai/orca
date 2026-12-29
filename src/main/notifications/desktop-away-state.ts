import { DESKTOP_AWAY_SECONDS } from '../../shared/app-lifecycle/presence/desktop-away-threshold'

type IdleMonitor = {
  getSystemIdleState(threshold: number): string
  getSystemIdleTime(): number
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
