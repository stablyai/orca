import type { AppWindowEntry } from '../../window/app-window-registry'

// Pin one fallback window while main is closed so working and done land in the same completion coordinator.
let closedMainEffectDelegateWebContentsId: number | null = null
// Keep active main-owned working baselines so a newly pinned delegate announces turns that started before main closed (F4).
export const activeMainWorkingByPaneKey = new Map<string, Record<string, unknown>>()
export const seededDelegatePanes = new Set<string>()

export function resolveClosedMainEffectDelegate(
  liveFullWindows: readonly AppWindowEntry[],
  preferredFallback: AppWindowEntry | null
): AppWindowEntry | null {
  if (closedMainEffectDelegateWebContentsId !== null) {
    const pinned = liveFullWindows.find(
      (entry) =>
        entry.webContentsId === closedMainEffectDelegateWebContentsId &&
        !entry.window.isDestroyed() &&
        !entry.window.webContents.isDestroyed()
    )
    if (pinned) {
      return pinned
    }
    closedMainEffectDelegateWebContentsId = null
    seededDelegatePanes.clear()
  }
  const chosen =
    (preferredFallback &&
    !preferredFallback.window.isDestroyed() &&
    !preferredFallback.window.webContents.isDestroyed()
      ? preferredFallback
      : null) ??
    liveFullWindows.find(
      (entry) => !entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()
    ) ??
    null
  const nextId = chosen?.webContentsId ?? null
  if (nextId !== closedMainEffectDelegateWebContentsId) {
    seededDelegatePanes.clear()
  }
  closedMainEffectDelegateWebContentsId = nextId
  return chosen
}

export function clearClosedMainEffectDelegatePin(): void {
  if (closedMainEffectDelegateWebContentsId !== null) {
    closedMainEffectDelegateWebContentsId = null
    seededDelegatePanes.clear()
  }
}

export function clearClosedMainEffectDelegateState(): void {
  closedMainEffectDelegateWebContentsId = null
  activeMainWorkingByPaneKey.clear()
  seededDelegatePanes.clear()
}

export function resetClosedMainEffectDelegateForTests(): void {
  clearClosedMainEffectDelegateState()
}

export function clearClosedMainWorkingBaselineForPane(paneKey: string): void {
  activeMainWorkingByPaneKey.delete(paneKey)
  seededDelegatePanes.delete(paneKey)
}
