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

let broadcaster: FullWindowBroadcaster | null = null

export function setFullWindowBroadcaster(next: FullWindowBroadcaster | null): void {
  broadcaster = next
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
    !fallbackWindow.webContents.isDestroyed()
  ) {
    fallbackWindow.webContents.send(channel, ...args)
    return 1
  }
  return 0
}
