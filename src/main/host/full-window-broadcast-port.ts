export type BroadcastableWindow = {
  isDestroyed(): boolean
  webContents: {
    id: number
    isDestroyed(): boolean
    send(channel: string, ...args: unknown[]): void
  }
}

export type FullWindowBroadcaster = (
  fallbackWindow: BroadcastableWindow | null | undefined,
  channel: string,
  ...args: unknown[]
) => number

export type FullWindowLiveChecker = (
  fallbackWindow: Pick<BroadcastableWindow, 'isDestroyed'> | null | undefined
) => boolean

let broadcaster: FullWindowBroadcaster | null = null
let liveChecker: FullWindowLiveChecker | null = null

export function setFullWindowBroadcaster(next: FullWindowBroadcaster | null): void {
  broadcaster = next
}

export function setFullWindowLiveChecker(next: FullWindowLiveChecker | null): void {
  liveChecker = next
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
