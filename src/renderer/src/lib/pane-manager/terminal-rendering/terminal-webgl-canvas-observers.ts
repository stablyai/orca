export type CanvasGeometryTarget = {
  hasBox: boolean
  boxHiddenDeadline: number | null
  lastDevicePixelSize: { width: number; height: number } | null
  syncHiddenState: () => void
}

export type CanvasReleaseRecord = CanvasGeometryTarget & {
  terminalKey?: object
  view: Window & typeof globalThis
  disconnectObservers?: () => void
  cancelTimer: () => void
  timer: number | null
  timerDeadline: number | null
  unsubscribeReleasable: (() => void) | null
  unsubscribeSyncSettle: (() => void) | null
  occluded: boolean
  suspended: boolean
  occludedDeadline: number | null
  suspendedDeadline: number | null
  syncWatchdogChecked: boolean
  released: boolean
  tracked: boolean
  canRelease: () => boolean
  onBeforeRestore?: () => void
  isVisibleForRestore: () => boolean
  restoreFromStaggeredQueue: () => void
}

export function subscribeTerminalSyncSettle(
  terminalKey: object | undefined,
  onActivity: () => void
): (() => void) | null {
  if (!terminalKey) {
    return null
  }
  const observable: {
    onWriteParsed?: (listener: () => void) => { dispose: () => void }
    onRender?: (listener: () => void) => { dispose: () => void }
  } = terminalKey
  const disposables: { dispose: () => void }[] = []
  if (typeof observable.onWriteParsed === 'function') {
    disposables.push(observable.onWriteParsed(onActivity))
  }
  if (typeof observable.onRender === 'function') {
    disposables.push(observable.onRender(onActivity))
  }
  if (disposables.length === 0) {
    return null
  }
  return () => {
    for (const disposable of disposables) {
      try {
        disposable.dispose()
      } catch {}
    }
    disposables.length = 0
  }
}

export function toggleWeakFlag(set: WeakSet<object>, key: object, active: boolean): void {
  if (active) {
    set.add(key)
  } else {
    set.delete(key)
  }
}

/** Observes box visibility and hidden-time backing regrowth so hidden WebGL canvases collapse and restore cleanly. */
export function observeWebglCanvasGeometry(
  view: Window & typeof globalThis,
  canvas: HTMLCanvasElement,
  target: CanvasGeometryTarget,
  hiddenReleaseDelayMs: number
): () => void {
  const resize = new view.ResizeObserver((entries) => {
    const entry = entries.at(-1)
    const box = entry?.contentRect
    const nextHasBox = Boolean(box && (box.width > 0 || box.height > 0))
    if (nextHasBox !== target.hasBox) {
      target.hasBox = nextHasBox
      target.boxHiddenDeadline = nextHasBox ? null : Date.now() + hiddenReleaseDelayMs
    }
    const devicePixels = entry?.devicePixelContentBoxSize?.[0]
    if (devicePixels && (devicePixels.inlineSize > 0 || devicePixels.blockSize > 0)) {
      target.lastDevicePixelSize = {
        width: devicePixels.inlineSize,
        height: devicePixels.blockSize
      }
    }
    target.syncHiddenState()
  })
  // Why: a resize while hidden regrows the backing without a box change, so no resize entry follows.
  const mutation = new view.MutationObserver(() => {
    if (canvas.width > 0 && canvas.height > 0) {
      target.lastDevicePixelSize = { width: canvas.width, height: canvas.height }
      // Heavy resume fit can resize and paint before ResizeObserver reports the restored box; avoid collapsing a live reveal frame.
      if (!target.hasBox && canvas.isConnected && canvas.getClientRects?.().length > 0) {
        target.hasBox = true
        target.boxHiddenDeadline = null
      }
    }
    target.syncHiddenState()
  })
  resize.observe(canvas)
  mutation.observe(canvas, { attributeFilter: ['width', 'height'] })
  return () => {
    resize.disconnect()
    mutation.disconnect()
  }
}
