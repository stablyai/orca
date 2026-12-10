import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import {
  clampSettingsWindowBounds,
  defaultSettingsWindowBounds,
  readSettingsWindowBounds,
  SETTINGS_WINDOW_MIN_HEIGHT,
  SETTINGS_WINDOW_MIN_WIDTH,
  writeSettingsWindowBounds,
  type SettingsWindowBounds
} from './settings-window-bounds'
import { SettingsSlot } from './SettingsHost'

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
type Gesture = { kind: 'move' } | { kind: 'resize'; edge: Edge }

const EDGES: readonly Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

const EDGE_CLASSES: Record<Edge, string> = {
  n: 'top-0 left-2 right-2 h-1 cursor-ns-resize',
  s: 'bottom-0 left-2 right-2 h-1 cursor-ns-resize',
  e: 'right-0 top-2 bottom-2 w-1 cursor-ew-resize',
  w: 'left-0 top-2 bottom-2 w-1 cursor-ew-resize',
  ne: 'top-0 right-0 size-2.5 cursor-nesw-resize',
  sw: 'bottom-0 left-0 size-2.5 cursor-nesw-resize',
  nw: 'top-0 left-0 size-2.5 cursor-nwse-resize',
  se: 'bottom-0 right-0 size-2.5 cursor-nwse-resize'
}

function viewport(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight }
}

function initialBounds(): SettingsWindowBounds {
  const saved = readSettingsWindowBounds()
  return saved
    ? clampSettingsWindowBounds(saved, viewport())
    : defaultSettingsWindowBounds(viewport())
}

function applyGesture(
  start: SettingsWindowBounds,
  gesture: Gesture,
  dx: number,
  dy: number
): SettingsWindowBounds {
  const view = viewport()
  // The viewport caps the minimum too, or a narrow window would jump when a west or north resize starts.
  const minWidth = Math.min(SETTINGS_WINDOW_MIN_WIDTH, view.width)
  const minHeight = Math.min(SETTINGS_WINDOW_MIN_HEIGHT, view.height)
  if (gesture.kind === 'move') {
    return { ...start, x: start.x + dx, y: start.y + dy }
  }
  const next = { ...start }
  const { edge } = gesture
  if (edge.includes('e')) {
    next.width = start.width + dx
  }
  if (edge.includes('s')) {
    next.height = start.height + dy
  }
  // West and north: size first, then position from the fixed opposite edge, so the minimum stops the edge.
  if (edge.includes('w')) {
    next.width = Math.min(view.width, Math.max(minWidth, start.width - dx))
    next.x = start.x + start.width - next.width
  }
  if (edge.includes('n')) {
    const bottom = start.y + start.height
    next.height = Math.min(bottom, view.height, Math.max(minHeight, start.height - dy))
    next.y = bottom - next.height
  }
  return next
}

// Canceling pointerdown alone does not stop Chromium from starting a text selection.
function preventTextSelection(event: React.MouseEvent): void {
  event.preventDefault()
}

/** Settings as a movable, resizable window floating over the current view. */
export function SettingsWindow(): React.JSX.Element | null {
  // Maximized, the shell lays Settings out as a full page instead.
  const floating = useAppStore((s) => s.settingsWindowOpen && !s.settingsWindowMaximized)
  return floating ? <SettingsWindowFrame /> : null
}

function SettingsWindowFrame(): React.JSX.Element {
  const t = useTranslate()
  const [bounds, setBounds] = useState(initialBounds)
  const setMaximized = useAppStore((s) => s.setSettingsWindowMaximized)
  // One gesture at a time: a second pointer would move the window from its own origin.
  const gestureActive = useRef(false)

  useEffect(() => {
    const onResize = (): void => setBounds((b) => clampSettingsWindowBounds(b, viewport()))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const startGesture = useCallback(
    (gesture: Gesture) => (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || gestureActive.current) {
        return
      }
      event.preventDefault()
      gestureActive.current = true
      const target = event.currentTarget
      const pointerId = event.pointerId
      target.setPointerCapture(pointerId)
      const start = bounds
      let latest = bounds
      const originX = event.clientX
      const originY = event.clientY
      const onMove = (move: PointerEvent): void => {
        if (move.pointerId !== pointerId) {
          return
        }
        latest = clampSettingsWindowBounds(
          applyGesture(start, gesture, move.clientX - originX, move.clientY - originY),
          viewport()
        )
        setBounds(latest)
      }
      const onEnd = (end: PointerEvent): void => {
        if (end.pointerId !== pointerId) {
          return
        }
        gestureActive.current = false
        target.removeEventListener('pointermove', onMove)
        target.removeEventListener('pointerup', onEnd)
        target.removeEventListener('pointercancel', onEnd)
        writeSettingsWindowBounds(latest)
      }
      target.addEventListener('pointermove', onMove)
      target.addEventListener('pointerup', onEnd)
      target.addEventListener('pointercancel', onEnd)
    },
    [bounds]
  )

  const style: React.CSSProperties = {
    left: bounds.x,
    top: bounds.y,
    width: bounds.width,
    height: bounds.height
  }

  return (
    <div
      // A region, not a dialog: it is the Settings page itself, so page Escape handlers must still run.
      role="region"
      aria-label={t('settings.breadcrumb.settings', 'Settings')}
      data-settings-window=""
      data-paints-over-native-views=""
      className={cn(
        // no-drag: the titlebar's OS drag region would swallow pointer events. z-[44]: under the floating workspace (45).
        'fixed z-[44] flex flex-col overflow-hidden rounded-lg border border-floating-border bg-worktree-sidebar text-foreground [-webkit-app-region:no-drag]',
        'shadow-[0_4px_12px_rgba(0,0,0,0.16),0_24px_64px_rgba(0,0,0,0.32)] dark:shadow-[0_8px_20px_rgba(0,0,0,0.35),0_28px_72px_rgba(0,0,0,0.58)]'
      )}
      style={style}
    >
      <div
        className="flex h-7 shrink-0 cursor-default items-center px-3"
        onPointerDown={startGesture({ kind: 'move' })}
        onMouseDown={preventTextSelection}
        onDoubleClick={() => setMaximized(true)}
      >
        <span className="flex-1 truncate text-xs font-medium text-muted-foreground">
          {t('settings.breadcrumb.settings', 'Settings')}
        </span>
      </div>
      <SettingsSlot />
      {EDGES.map((edge) => (
        <div
          key={edge}
          aria-hidden
          className={cn('absolute z-10', EDGE_CLASSES[edge])}
          onPointerDown={startGesture({ kind: 'resize', edge })}
          onMouseDown={preventTextSelection}
        />
      ))}
    </div>
  )
}
