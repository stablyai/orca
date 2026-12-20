import { screen } from 'electron'
import type { WindowChromeUIState } from '../../../shared/ui-chrome/window-chrome-ui-state'
import type {
  WindowBoundsRect,
  WindowDropPoint
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { MinimumWindowSize, SecondaryAppWindowKind } from '../window-list/window-list-types'

export const SECONDARY_WINDOW_CASCADE_OFFSET_PX = 28
export const SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH = 1400

export const DEFAULT_SECONDARY_WINDOW_SIZE: Record<
  SecondaryAppWindowKind,
  { readonly width: number; readonly height: number }
> = {
  project: { width: 1200, height: 800 },
  bot: { width: 1160, height: 780 },
  'bot-view': { width: 1160, height: 780 },
  workspace: { width: 1160, height: 780 },
  tab: { width: 1120, height: 740 }
}

/** Read the target display work area for `sourceBounds` (or primary display), returning null if unavailable. */
export function resolveDisplayWorkAreaForBounds(
  sourceBounds: WindowBoundsRect | null
): WindowBoundsRect | null {
  try {
    const display = sourceBounds
      ? screen.getDisplayMatching(sourceBounds)
      : screen.getPrimaryDisplay()
    const wa = display?.workArea
    if (
      wa &&
      Number.isFinite(wa.x) &&
      Number.isFinite(wa.y) &&
      Number.isFinite(wa.width) &&
      Number.isFinite(wa.height) &&
      wa.width > 0 &&
      wa.height > 0
    ) {
      return { x: wa.x, y: wa.y, width: wa.width, height: wa.height }
    }
  } catch {
    // Screen queries can throw before app ready or in headless test harnesses.
  }
  return null
}

/** Compute initial bounds for a newly popped-out window: inherit source size, offset slightly, clamp to display. */
export function resolveInitialSecondaryWindowBounds(params: {
  readonly dropPoint?: WindowDropPoint
  readonly requestedBounds?: WindowBoundsRect | null
  readonly sourceBounds: WindowBoundsRect | null
  readonly minimum: MinimumWindowSize
  readonly workArea: WindowBoundsRect | null
}): WindowBoundsRect | null {
  const { requestedBounds, sourceBounds, minimum, workArea } = params
  if (requestedBounds) {
    return requestedBounds
  }
  if (!sourceBounds) {
    return null
  }
  let width = Math.max(minimum.minWidth, sourceBounds.width)
  let height = Math.max(minimum.minHeight, sourceBounds.height)
  let x = sourceBounds.x + SECONDARY_WINDOW_CASCADE_OFFSET_PX
  let y = sourceBounds.y + SECONDARY_WINDOW_CASCADE_OFFSET_PX

  if (params.dropPoint) {
    x = params.dropPoint.x - width / 2
    y = params.dropPoint.y - 18
  }

  if (workArea) {
    width = Math.min(width, Math.max(minimum.minWidth, workArea.width))
    height = Math.min(height, Math.max(minimum.minHeight, workArea.height))
    if (x + width > workArea.x + workArea.width) {
      x = Math.max(workArea.x, workArea.x + workArea.width - width)
    }
    if (x < workArea.x) {
      x = workArea.x
    }
    if (y + height > workArea.y + workArea.height) {
      y = Math.max(workArea.y, workArea.y + workArea.height - height)
    }
    if (y < workArea.y) {
      y = workArea.y
    }
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height)
  }
}

/** Newly opened tab pop-outs hide both sidebars; other secondary windows keep the left sidebar and open the right only when wide. */
export function resolveInitialSecondaryWindowChromeUI(
  inheritedUI: WindowChromeUIState,
  initialWidth: number,
  kind: SecondaryAppWindowKind
): WindowChromeUIState {
  if (kind === 'tab') {
    return {
      ...inheritedUI,
      sidebarOpen: false,
      rightSidebarOpen: false
    }
  }
  return {
    ...inheritedUI,
    rightSidebarOpen:
      Boolean(inheritedUI.rightSidebarOpen) &&
      initialWidth >= SECONDARY_WINDOW_WIDE_RIGHT_SIDEBAR_MIN_WIDTH
  }
}
