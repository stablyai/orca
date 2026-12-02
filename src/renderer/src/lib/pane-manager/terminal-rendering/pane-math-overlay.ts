import type { IDisposable, Terminal } from '@xterm/xterm'
import { fingerprintString } from '../../../../../shared/text/string-fingerprint'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { collectTerminalMathPlacements } from './terminal-math-inline-layout'
import type { CellSize } from './terminal-math-overlay-layout'
import { createTerminalMathPainter } from './terminal-math-painter'
import type { renderTerminalMath } from './terminal-math-typeset'

type XtermWithMathGeometry = Terminal & {
  _core?: {
    _renderService?: { dimensions?: { css: { cell: CellSize } } }
    _themeService?: {
      colors: {
        background: { rgba: number }
        foreground: { css: string }
        ansi: readonly { css: string }[]
      }
    }
    _selectionService?: {
      onRequestRedraw(listener: (event: { columnSelectMode: boolean }) => void): IDisposable
    }
  }
}
type Overlay = { invalidate(): void; dispose(): void }
const overlays = new WeakMap<ManagedPaneInternal, Overlay>()
let typesetterLoad: ReturnType<typeof loadTypesetter> | undefined

function loadTypesetter() {
  return import('./terminal-math-typeset').catch((error) => {
    typesetterLoad = undefined
    console.warn('[terminal] math typesetter failed to load', error)
    return undefined
  })
}

export function attachTerminalMathOverlay(pane: ManagedPaneInternal): void {
  if (overlays.has(pane)) {
    return
  }
  const terminal: XtermWithMathGeometry = pane.terminal
  const screenElement = terminal.screenElement
  if (!screenElement) {
    return
  }
  const screen = screenElement
  const fonts = screen.ownerDocument.fonts
  const layer = screen.ownerDocument.createElement('div')
  layer.className = 'pane-math-overlay'
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  const painter = createTerminalMathPainter(layer)
  let frame: number | null = null
  let signature: string | undefined = ''
  let screenSignature = ''
  let geometryDirty = true
  let columnSelection = false
  let dirtyVersion = 0
  let processedVersion = -1
  let lastViewportY = -1
  let lastCursorRow = -1
  let lastCursorCol = -1
  let typesetter: typeof renderTerminalMath | undefined
  let waitingForTypesetter = false

  function clear(): void {
    if (signature !== '') {
      painter.clear()
      signature = ''
    }
  }

  function cancelFrame(): void {
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
  }

  function schedule(): void {
    if (terminal.buffer.active.type === 'alternate') {
      cancelFrame()
      clear()
    } else if (frame === null) {
      frame = requestAnimationFrame(update)
    }
  }

  function invalidate(): void {
    dirtyVersion++
    schedule()
  }

  function warmTypesetter(): void {
    if (typesetter || waitingForTypesetter) {
      return
    }
    waitingForTypesetter = true
    typesetterLoad ??= loadTypesetter()
    void typesetterLoad
      .then(async (module) => {
        if (!module || overlays.get(pane)?.invalidate !== invalidate) {
          return
        }
        await module.warmTerminalMathFonts(fonts)
        if (overlays.get(pane)?.invalidate === invalidate) {
          typesetter = module.renderTerminalMath
          schedule()
        }
      })
      .finally(() => {
        waitingForTypesetter = false
      })
  }

  function onRender(): void {
    if (dirtyVersion !== processedVersion) {
      return
    }
    const buffer = terminal.buffer.active
    // Some viewport and cursor moves only notify the renderer.
    if (
      buffer.type !== 'alternate' &&
      (buffer.viewportY !== lastViewportY ||
        buffer.baseY + buffer.cursorY !== lastCursorRow ||
        buffer.cursorX !== lastCursorCol)
    ) {
      invalidate()
    }
  }

  function update(): void {
    frame = null
    if (dirtyVersion === processedVersion) {
      return
    }
    const buffer = terminal.buffer.active
    if (buffer.type === 'alternate') {
      clear()
      return
    }
    if (!typesetter) {
      warmTypesetter()
      return
    }
    processedVersion = dirtyVersion
    const { viewportY, baseY, cursorY, cursorX } = buffer
    const cursorBufferRow = baseY + cursorY
    lastViewportY = viewportY
    lastCursorRow = cursorBufferRow
    lastCursorCol = cursorX
    const { cols, rows } = terminal
    const selection = terminal.hasSelection() ? terminal.getSelectionPosition() : undefined
    const cell = terminal._core?._renderService?.dimensions?.css.cell
    const colors = terminal._core?._themeService?.colors
    const {
      theme,
      fontSize,
      fontFamily,
      fontWeight,
      fontWeightBold,
      letterSpacing,
      drawBoldTextInBrightColors
    } = terminal.options
    // Even a translucent xterm background must fully mask the raw TeX.
    const background = colors
      ? `#${(colors.background.rgba >>> 8).toString(16).padStart(6, '0')}`
      : theme?.background
    const foreground = colors?.foreground.css ?? theme?.foreground
    const typography = { fontSize, fontFamily, fontWeight, fontWeightBold, letterSpacing }
    const placements = collectTerminalMathPlacements(
      buffer,
      { viewportY, cols, rows, cursorBufferRow, cursorCol: cursorX },
      {
        background,
        foreground,
        ansi: colors?.ansi,
        brightBold: drawBoldTextInBrightColors ?? true
      },
      selection,
      columnSelection
    )
    if (!placements.length) {
      clear()
      return
    }
    const nextSignature = fingerprintString(
      JSON.stringify([viewportY, cols, rows, cell, background, foreground, typography, placements])
    )
    if (!geometryDirty && signature === nextSignature) {
      return
    }
    const width = screen.clientWidth
    const height = screen.clientHeight
    if (!width || !height) {
      clear()
      return
    }
    const screenRect = screen.getBoundingClientRect()
    const containerRect = pane.xtermContainer.getBoundingClientRect()
    const left = screenRect.left - containerRect.left
    const top = screenRect.top - containerRect.top
    const nextScreenSignature = `${left}:${top}:${width}:${height}`
    geometryDirty = false
    if (nextScreenSignature !== screenSignature) {
      Object.assign(layer.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`
      })
      screenSignature = nextScreenSignature
    } else if (signature === nextSignature) {
      return
    }
    signature = nextSignature
    layer.style.setProperty('--pane-math-background', background ?? '')
    layer.style.color = foreground ?? ''
    if (!layer.parentElement) {
      pane.xtermContainer.append(layer)
    }
    painter.paint(
      placements,
      viewportY,
      {
        width: cell?.width || width / cols,
        height: cell?.height || height / rows
      },
      typesetter,
      typography
    )
  }

  const refreshGeometry = (): void => {
    geometryDirty = true
    invalidate()
  }
  const resize = new ResizeObserver(refreshGeometry)
  resize.observe(screen)
  const refreshFonts = (): void => {
    if (signature) {
      signature = undefined
      painter.invalidateMetrics()
      invalidate()
    }
  }
  fonts.addEventListener('loadingdone', refreshFonts)
  function invalidateSelection(): void {
    painter.updateSelection(
      terminal.hasSelection() ? terminal.getSelectionPosition() : undefined,
      columnSelection
    )
    invalidate()
  }
  const subscriptions = [
    terminal.onRender(onRender),
    terminal.onScroll(invalidate),
    terminal.onResize(refreshGeometry),
    terminal.onWriteParsed(invalidate),
    terminal.buffer.onBufferChange(invalidate),
    terminal.onSelectionChange(invalidateSelection),
    terminal._core?._selectionService?.onRequestRedraw(({ columnSelectMode }) => {
      columnSelection = columnSelectMode
      invalidateSelection()
    })
  ]
  overlays.set(pane, {
    invalidate,
    dispose: () => {
      for (const subscription of subscriptions) {
        subscription?.dispose()
      }
      fonts.removeEventListener('loadingdone', refreshFonts)
      resize.disconnect()
      cancelFrame()
      layer.remove()
    }
  })
  warmTypesetter()
  invalidate()
}

export function detachTerminalMathOverlay(pane: ManagedPaneInternal): void {
  overlays.get(pane)?.dispose()
  overlays.delete(pane)
}

export function setTerminalMathRenderingEnabled(pane: ManagedPaneInternal, enabled: boolean): void {
  if (enabled) {
    attachTerminalMathOverlay(pane)
    refreshTerminalMathOverlayTheme(pane)
  } else {
    detachTerminalMathOverlay(pane)
  }
}

export function refreshTerminalMathOverlayTheme(pane: ManagedPaneInternal): void {
  overlays.get(pane)?.invalidate()
}
