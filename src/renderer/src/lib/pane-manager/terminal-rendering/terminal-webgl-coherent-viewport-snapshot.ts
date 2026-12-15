import { isSynchronizedOutputHeld } from './terminal-render-pause-release'

// Bounded text snapshot avoids GPU VRAM retention (~4-32 KiB max) while preserving the last coherent viewport across 0x0 release.
const MAX_SNAPSHOT_ROWS = 200
const MAX_SNAPSHOT_CHARS = 32_768
// Slightly above xterm's 1000ms DEC-2026 watchdog so synchronous completion fires even when rAF is withheld.
const SYNC_RESTORE_WATCHDOG_MS = 1_050

type CoherentViewportSnapshot = {
  text: string
  background: string
  foreground: string
  fontFamily: string
  fontSize: number
  lineHeight: number
}

type SnapshotTerminalLike = {
  rows?: number
  buffer?: {
    active?: {
      viewportY?: number
      getLine?: (
        index: number
      ) => { translateToString?: (trimRight?: boolean) => string } | undefined
    }
  }
  options?: {
    fontFamily?: string
    fontSize?: number
    lineHeight?: number
    theme?: {
      background?: string
      foreground?: string
    }
  }
  onWriteParsed?: (listener: () => void) => { dispose: () => void }
}

const snapshotsByTerminal = new WeakMap<object, CoherentViewportSnapshot>()
const pendingSyncRestoreCancel = new WeakMap<object, () => void>()

export function captureCoherentViewportSnapshot(terminal: SnapshotTerminalLike | undefined): void {
  if (!terminal || typeof terminal !== 'object') {
    return
  }
  const rows = terminal.rows
  const active = terminal.buffer?.active
  if (typeof rows !== 'number' || rows < 1 || !active || typeof active.getLine !== 'function') {
    return
  }
  const viewportY = typeof active.viewportY === 'number' ? Math.max(0, active.viewportY) : 0
  const maxRows = Math.min(rows, MAX_SNAPSHOT_ROWS)
  const lines: string[] = []
  let totalChars = 0
  for (let r = 0; r < maxRows; r++) {
    const raw = active.getLine(viewportY + r)?.translateToString?.(true) ?? ''
    if (totalChars + raw.length + 1 > MAX_SNAPSHOT_CHARS) {
      lines.push(raw.slice(0, Math.max(0, MAX_SNAPSHOT_CHARS - totalChars)))
      break
    }
    lines.push(raw)
    totalChars += raw.length + 1
  }
  const opts = terminal.options
  snapshotsByTerminal.set(terminal, {
    text: lines.join('\n'),
    background: opts?.theme?.background ?? 'transparent',
    foreground: opts?.theme?.foreground ?? 'inherit',
    fontFamily: opts?.fontFamily ?? 'monospace',
    fontSize: typeof opts?.fontSize === 'number' && opts.fontSize > 0 ? opts.fontSize : 13,
    lineHeight: typeof opts?.lineHeight === 'number' && opts.lineHeight > 0 ? opts.lineHeight : 1.2
  })
}

export function cancelPendingSyncRestore(terminal: object | undefined): void {
  if (!terminal) {
    return
  }
  const cancel = pendingSyncRestoreCancel.get(terminal)
  if (cancel) {
    pendingSyncRestoreCancel.delete(terminal)
    cancel()
  }
}

export function clearCoherentViewportSnapshot(terminal: object | undefined): void {
  if (!terminal) {
    return
  }
  cancelPendingSyncRestore(terminal)
  snapshotsByTerminal.delete(terminal)
}

function mountCoherentViewportOverlay(
  canvas: HTMLCanvasElement,
  snapshot: CoherentViewportSnapshot
): HTMLElement | null {
  const parent = canvas.parentElement
  const doc = canvas.ownerDocument
  if (!parent || !doc || typeof doc.createElement !== 'function') {
    return null
  }
  const overlay = doc.createElement('pre')
  overlay.dataset.orcaCoherentViewportSnapshot = 'true'
  overlay.textContent = snapshot.text
  overlay.style.position = 'absolute'
  overlay.style.inset = '0'
  overlay.style.margin = '0'
  overlay.style.padding = '0'
  overlay.style.overflow = 'hidden'
  overlay.style.whiteSpace = 'pre'
  overlay.style.pointerEvents = 'none'
  overlay.style.zIndex = '10'
  overlay.style.backgroundColor = snapshot.background
  overlay.style.color = snapshot.foreground
  overlay.style.fontFamily = snapshot.fontFamily
  overlay.style.fontSize = `${snapshot.fontSize}px`
  overlay.style.lineHeight = String(snapshot.lineHeight)
  parent.appendChild(overlay)
  return overlay
}

/**
 * Holds a restored canvas through an active post-collapse DEC-2026 frame: displays the cached coherent
 * viewport snapshot while buffered, then presents synchronously on frame close or cancellable timeout
 * fallback (independent of requestAnimationFrame).
 */
export function holdRestoredCanvasThroughSyncOutput(
  terminal: SnapshotTerminalLike,
  canvas: HTMLCanvasElement,
  bufferSyncRefresh: () => void,
  presentSyncNow: () => void,
  presentForceFallback: () => void
): void {
  cancelPendingSyncRestore(terminal)
  const snapshot = snapshotsByTerminal.get(terminal)
  const overlay = snapshot ? mountCoherentViewportOverlay(canvas, snapshot) : null
  bufferSyncRefresh()

  const view = canvas.ownerDocument?.defaultView
  let disposed = false
  let writeParsedSub: { dispose: () => void } | null = null
  let cancelTimer: (() => void) | null = null

  const cleanup = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    if (pendingSyncRestoreCancel.get(terminal) === cleanup) {
      pendingSyncRestoreCancel.delete(terminal)
    }
    writeParsedSub?.dispose()
    writeParsedSub = null
    cancelTimer?.()
    cancelTimer = null
    overlay?.remove()
  }

  const finish = (fromTimeout: boolean): void => {
    cleanup()
    snapshotsByTerminal.delete(terminal)
    if (!isSynchronizedOutputHeld(terminal)) {
      presentSyncNow()
    } else if (fromTimeout) {
      presentForceFallback()
    }
  }

  if (typeof terminal.onWriteParsed === 'function') {
    writeParsedSub = terminal.onWriteParsed(() => {
      if (!disposed && !isSynchronizedOutputHeld(terminal)) {
        finish(false)
      }
    })
  }
  if (typeof view?.setTimeout === 'function' && typeof view.clearTimeout === 'function') {
    const id = view.setTimeout(() => {
      if (!disposed) {
        finish(true)
      }
    }, SYNC_RESTORE_WATCHDOG_MS)
    cancelTimer = () => view.clearTimeout(id)
  } else {
    const id = setTimeout(() => {
      if (!disposed) {
        finish(true)
      }
    }, SYNC_RESTORE_WATCHDOG_MS)
    cancelTimer = () => clearTimeout(id)
  }
  pendingSyncRestoreCancel.set(terminal, cleanup)
}
