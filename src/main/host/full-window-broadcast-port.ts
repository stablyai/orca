export type BroadcastableWindow = {
  isDestroyed(): boolean
  webContents: {
    id: number
    isDestroyed(): boolean
    send(channel: string, ...args: unknown[]): void
  }
}

type FullWindowBroadcaster = (
  fallbackWindow: BroadcastableWindow | null | undefined,
  channel: string,
  ...args: unknown[]
) => number

type FullWindowLiveChecker = (
  fallbackWindow: Pick<BroadcastableWindow, 'isDestroyed'> | null | undefined
) => boolean

type FullWindowVisibilityChecker = () => boolean

type AllWindowBroadcaster = (channel: string, ...args: unknown[]) => void

type ShownVisibleWindowChecker = () => boolean | Promise<boolean>

let broadcaster: FullWindowBroadcaster | null = null
let liveChecker: FullWindowLiveChecker | null = null
let visibilityChecker: FullWindowVisibilityChecker | null = null
let allWindowBroadcaster: AllWindowBroadcaster | null = null
let shownVisibleWindowChecker: ShownVisibleWindowChecker | null = null
const fullWindowOpenedListeners = new Set<() => void>()
export function onFullWindowOpened(listener: () => void): () => void {
  fullWindowOpenedListeners.add(listener)
  return () => fullWindowOpenedListeners.delete(listener)
}
export function notifyFullWindowOpened(): void {
  for (const listener of fullWindowOpenedListeners) {
    listener()
  }
}

export function setFullWindowBroadcaster(next: FullWindowBroadcaster | null): void {
  broadcaster = next
}

export function setFullWindowLiveChecker(next: FullWindowLiveChecker | null): void {
  liveChecker = next
}

export function setFullWindowVisibilityChecker(next: FullWindowVisibilityChecker | null): void {
  visibilityChecker = next
}

export function setAllWindowBroadcaster(next: AllWindowBroadcaster | null): void {
  allWindowBroadcaster = next
}

export function setShownVisibleWindowChecker(next: ShownVisibleWindowChecker | null): void {
  shownVisibleWindowChecker = next
}

/** True while any desktop window is visible (or the host has no window to wait on). */
export function anyWindowVisible(): boolean {
  return visibilityChecker ? visibilityChecker() : true
}

/** Broadcasts to every live desktop window when the host wires a broadcaster. */
export function broadcastToAllWindows(channel: string, ...args: unknown[]): void {
  allWindowBroadcaster?.(channel, ...args)
}

/** True only when a user-visible app window (shown, not hidden helper or minimized) is open. */
export function hasShownVisibleWindow(): boolean | Promise<boolean> {
  return shownVisibleWindowChecker ? shownVisibleWindowChecker() : false
}

/** True while any registered full desktop window is live, or the passed fallback window is live. */
export function hasLiveFullWindowOrFallback(
  fallbackWindow: Pick<BroadcastableWindow, 'isDestroyed'> | null | undefined
): boolean {
  if (liveChecker) {
    return liveChecker(fallbackWindow)
  }
  return Boolean(fallbackWindow && !fallbackWindow.isDestroyed())
}

/** Broadcasts to every registered full desktop window when running in Electron, else falls back to the passed window. */
export function broadcastToFullWindowsOrFallback(
  fallbackWindow: BroadcastableWindow | null | undefined,
  channel: string,
  ...args: unknown[]
): number {
  if (broadcaster) {
    return broadcaster(fallbackWindow, channel, ...args)
  }
  if (
    fallbackWindow &&
    !fallbackWindow.isDestroyed() &&
    !(
      typeof fallbackWindow.webContents.isDestroyed === 'function' &&
      fallbackWindow.webContents.isDestroyed()
    )
  ) {
    fallbackWindow.webContents.send(channel, ...args)
    return 1
  }
  return 0
}
