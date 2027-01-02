import { cancelPendingSyncPresent } from './terminal-render-pause-release'

export type CanvasReleaseHooks =
  | (() => void)
  | {
      onSyncHold?: () => void
      onRelease?: () => void
      onBeforeRestore?: () => void
      getWebglContext?: () => WebGL2RenderingContext | undefined
      isSynchronizedFrameActive?: () => boolean
      /** False for laid-out hidden prewarms (e.g. opacity:0 worktrees) so unminimize defers them after visible paint. */
      isVisible?: () => boolean
    }

type FlushParentBoxProbe = {
  isConnected: boolean
  getClientRects: () => { length: number }
}

type CanvasGeometryTarget = {
  terminalKey?: object
  hasBox: boolean
  flushingFrontBuffer: boolean
  flushParent: FlushParentBoxProbe | null
  boxHiddenDeadline: number | null
  lastDevicePixelSize: { width: number; height: number } | null
  syncHiddenState: () => void
}

export type CanvasReleaseRecord = CanvasGeometryTarget & {
  view: Window & typeof globalThis
  disconnectObservers?: () => void
  cancelTimer: () => void
  cancelFrontBufferFlush: (() => void) | null
  timer: number | null
  timerDeadline: number | null
  unsubscribeReleasable: (() => void) | null
  syncSettle: SyncSettleWatch | null
  occluded: boolean
  suspended: boolean
  occludedDeadline: number | null
  suspendedDeadline: number | null
  atlasShrunk: boolean
  released: boolean
  frontBufferFlushed: boolean
  frontBufferFlushRegrowthRetries: number
  tracked: boolean
  canRelease: () => boolean
  onBeforeRestore?: () => void
  isVisibleForRestore: () => boolean
  restoreFromStaggeredQueue: () => void
}

const SYNC_FRAME_WATCHDOG_CHECK_MS = 1_100

type SyncSettleWatch = { arm: () => void; dispose: () => void }

export function subscribeTerminalSyncSettle(
  terminalKey: object | undefined,
  view: Window & typeof globalThis,
  isSyncActive: () => boolean,
  onSettled: () => void
): SyncSettleWatch | null {
  if (!terminalKey) {
    return null
  }
  const observable: {
    onWriteParsed?: (listener: () => void) => { dispose: () => void }
    onRender?: (listener: () => void) => { dispose: () => void }
  } = terminalKey
  // A brief unpause can restart xterm's watchdog without a parse. Keep the earlier check too.
  let timer: number | undefined
  let checkUntil = 0
  const check = (): void => {
    timer = undefined
    const remaining = checkUntil - Date.now()
    if (!isSyncActive()) {
      onSettled()
    } else if (remaining > 0) {
      timer = view.setTimeout(check, remaining)
    }
  }
  const arm = (): void => {
    checkUntil = Date.now() + SYNC_FRAME_WATCHDOG_CHECK_MS
    timer ??= view.setTimeout(check, SYNC_FRAME_WATCHDOG_CHECK_MS)
  }
  const onProgress = (): void => {
    if (isSyncActive()) {
      arm()
    } else {
      onSettled()
    }
  }
  const disposables: { dispose: () => void }[] = []
  if (typeof observable.onWriteParsed === 'function') {
    disposables.push(observable.onWriteParsed(onProgress))
  }
  if (typeof observable.onRender === 'function') {
    disposables.push(observable.onRender(onProgress))
  }
  if (disposables.length === 0) {
    return null
  }
  const dispose = (): void => {
    view.clearTimeout(timer)
    for (const disposable of disposables) {
      try {
        disposable.dispose()
      } catch {}
    }
    disposables.length = 0
  }
  return { arm, dispose }
}

export function toggleWeakFlag(set: WeakSet<object>, key: object, active: boolean): void {
  if (active) {
    set.add(key)
  } else {
    set.delete(key)
  }
}

// Promotion and heavy fits can both beat the first visible ResizeObserver entry.
export function reconcileVisibleCanvasBox(
  canvas: HTMLCanvasElement,
  target: CanvasGeometryTarget
): void {
  const probe: FlushParentBoxProbe | null = target.flushingFrontBuffer ? target.flushParent : canvas
  if (!target.hasBox && probe && probe.isConnected && probe.getClientRects().length > 0) {
    target.hasBox = true
    target.boxHiddenDeadline = null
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
    if (target.flushingFrontBuffer) {
      return
    }
    const entry = entries.at(-1)
    const box = entry?.contentRect
    const nextHasBox = Boolean(box && (box.width > 0 || box.height > 0))
    if (!nextHasBox) {
      cancelPendingSyncPresent(target.terminalKey)
    }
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
    if (target.flushingFrontBuffer) {
      return
    }
    if (canvas.width > 0 && canvas.height > 0) {
      reconcileVisibleCanvasBox(canvas, target)
    }
    target.syncHiddenState()
  })
  try {
    // A sub-pixel move changes the device-pixel box without changing the CSS box.
    resize.observe(canvas, { box: 'device-pixel-content-box' })
  } catch {
    // Safari lacks that box; restore then uses xterm's cell-grid size.
    resize.observe(canvas)
  }
  mutation.observe(canvas, { attributeFilter: ['width', 'height'] })
  return () => {
    resize.disconnect()
    mutation.disconnect()
  }
}
