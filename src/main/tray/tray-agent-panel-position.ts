import type { Point, Rectangle } from 'electron'

export const PANEL_WIDTH = 360
const MIN_HEIGHT = 120
// The list scrolls inside the panel past this share of the screen.
const MAX_SCREEN_SHARE = 0.8
// macOS menus sit flush under the menu bar; Windows flyouts float clear of the taskbar.
const MAC_ICON_GAP = 1
const WINDOWS_TASKBAR_GAP = 8

export type PanelDisplay = { bounds: Rectangle; workArea: Rectangle }

type TaskbarSide = 'bottom' | 'top' | 'left' | 'right'
const TASKBAR_SIDES: TaskbarSide[] = ['bottom', 'top', 'left', 'right']

function panelHeight(contentHeight: number, workArea: Rectangle): number {
  return Math.round(
    Math.min(Math.max(contentHeight, MIN_HEIGHT), workArea.height * MAX_SCREEN_SHARE)
  )
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

/** macOS: under the menu-bar icon, starting at its left edge like a native status-item menu. */
export function macPanelBounds(
  anchor: Rectangle,
  workArea: Rectangle,
  contentHeight: number
): Rectangle {
  const height = panelHeight(contentHeight, workArea)
  // Native status-item menus open at the icon's left edge; near the screen edge they shift inward.
  const x = Math.min(
    Math.max(Math.round(anchor.x), workArea.x),
    workArea.x + workArea.width - PANEL_WIDTH
  )
  const below = anchor.y + anchor.height + MAC_ICON_GAP
  const y =
    below + height <= workArea.y + workArea.height ? below : anchor.y - MAC_ICON_GAP - height
  return { x, y: Math.max(y, workArea.y), width: PANEL_WIDTH, height }
}

/** Which screen edge the taskbar holding this icon is on, and whether it auto-hides. */
function taskbarSide(
  { bounds, workArea }: PanelDisplay,
  anchor: Rectangle
): { side: TaskbarSide; autoHide: boolean } {
  const reserved: Record<TaskbarSide, number> = {
    bottom: bounds.y + bounds.height - (workArea.y + workArea.height),
    top: workArea.y - bounds.y,
    left: workArea.x - bounds.x,
    right: bounds.x + bounds.width - (workArea.x + workArea.width)
  }
  const centerX = anchor.x + anchor.width / 2
  const centerY = anchor.y + anchor.height / 2
  const distance: Record<TaskbarSide, number> = {
    bottom: bounds.y + bounds.height - centerY,
    top: centerY - bounds.y,
    left: centerX - bounds.x,
    right: bounds.x + bounds.width - centerX
  }
  // A visible taskbar reserves its edge of the work area; an auto-hiding one reserves nothing,
  // so the icon's nearest screen edge is where it slides out from.
  const withTaskbar = TASKBAR_SIDES.filter((side) => reserved[side] > 0)
  const candidates = withTaskbar.length > 0 ? withTaskbar : TASKBAR_SIDES
  const side = candidates.reduce((nearest, next) =>
    distance[next] < distance[nearest] ? next : nearest
  )
  return { side, autoHide: withTaskbar.length === 0 }
}

/** Windows: clear of the taskbar on the side away from it, centred on the icon. */
export function windowsPanelBounds(
  anchor: Rectangle,
  display: PanelDisplay,
  contentHeight: number
): Rectangle {
  const { workArea } = display
  const height = panelHeight(contentHeight, workArea)
  const { side, autoHide } = taskbarSide(display, anchor)
  const centeredX = anchor.x + anchor.width / 2 - PANEL_WIDTH / 2
  const centeredY = anchor.y + anchor.height / 2 - height / 2
  // A visible taskbar is the work-area edge; an auto-hiding one covers the screen, so keep off the icon.
  const workBottom = workArea.y + workArea.height
  const workRight = workArea.x + workArea.width
  const position: Record<TaskbarSide, Point> = {
    bottom: { x: centeredX, y: (autoHide ? anchor.y : workBottom) - WINDOWS_TASKBAR_GAP - height },
    top: {
      x: centeredX,
      y: (autoHide ? anchor.y + anchor.height : workArea.y) + WINDOWS_TASKBAR_GAP
    },
    left: {
      x: (autoHide ? anchor.x + anchor.width : workArea.x) + WINDOWS_TASKBAR_GAP,
      y: centeredY
    },
    right: {
      x: (autoHide ? anchor.x : workRight) - WINDOWS_TASKBAR_GAP - PANEL_WIDTH,
      y: centeredY
    }
  }
  const { x, y } = position[side]
  return {
    x: Math.round(clamp(x, workArea.x, workRight - PANEL_WIDTH)),
    y: Math.round(clamp(y, workArea.y, workBottom - height)),
    width: PANEL_WIDTH,
    height
  }
}

/** The icon frame, or the click point when Windows reports no usable frame for the icon. */
export function resolveWindowsTrayAnchor(
  icon: Rectangle,
  cursor: Point,
  screens: Rectangle[]
): Rectangle {
  const centerX = icon.x + icon.width / 2
  const centerY = icon.y + icon.height / 2
  const onScreen =
    icon.width > 0 &&
    icon.height > 0 &&
    screens.some(
      (screen) =>
        centerX >= screen.x &&
        centerX < screen.x + screen.width &&
        centerY >= screen.y &&
        centerY < screen.y + screen.height
    )
  return onScreen ? icon : { x: cursor.x, y: cursor.y, width: 0, height: 0 }
}
