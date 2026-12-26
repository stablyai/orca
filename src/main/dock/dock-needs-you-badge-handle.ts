let stopDockNeedsYouBadgeImpl: (() => void) | null = null

/** Registered by desktop startup. Quit calls this without importing the badge graph. */
export function setDockNeedsYouBadgeStop(stop: (() => void) | null): void {
  stopDockNeedsYouBadgeImpl = stop
}

export function stopDockNeedsYouBadge(): void {
  const stop = stopDockNeedsYouBadgeImpl
  stopDockNeedsYouBadgeImpl = null
  stop?.()
}
