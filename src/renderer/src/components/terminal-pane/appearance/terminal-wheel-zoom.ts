import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { getPinchZoomFactor } from '@/lib/editor/view-state/image-viewer-zoom'

const GESTURE_IDLE_MS = 300
// A scroll covers far more distance than a pinch.
const CMD_SCROLL_DAMPING = 5

type TerminalWheelZoomHost = {
  getPanes: () => ManagedPane[]
  getFontSize: (pane: ManagedPane) => number
  setFontSize: (pane: ManagedPane, size: number) => void
  clampFontSize: (size: number) => number
}

/** Trackpad pinch and Cmd+scroll zoom the pane under the pointer. macOS only: elsewhere Ctrl+wheel already reaches the zoom command. */
export function installTerminalWheelZoom(
  container: HTMLElement,
  host: TerminalWheelZoomHost
): () => void {
  let zoomingLeafId: string | null = null
  let startSize = 0
  // The size the gesture asks for; the font follows in whole pixels from where it started.
  let requestedSize = 0
  let lastWheelAt = -Infinity

  const onWheel = (event: WheelEvent): void => {
    const continues = event.timeStamp - lastWheelAt <= GESTURE_IDLE_MS
    lastWheelAt = event.timeStamp
    // Pinch arrives as Ctrl+wheel.
    if (!event.ctrlKey && !event.metaKey) {
      zoomingLeafId = null
      return
    }
    const target = event.target
    const pane =
      target instanceof Node
        ? host.getPanes().find((candidate) => candidate.container.contains(target))
        : undefined
    if (!pane) {
      return
    }
    if (!continues || zoomingLeafId !== pane.leafId) {
      // Cmd pressed while a scroll still coasts is the start of a shortcut, not a zoom.
      if (continues && !event.ctrlKey) {
        return
      }
      zoomingLeafId = pane.leafId
      startSize = host.getFontSize(pane)
      requestedSize = startSize
    }
    event.preventDefault()
    event.stopPropagation()
    const deltaY = event.ctrlKey ? event.deltaY : event.deltaY / CMD_SCROLL_DAMPING
    // Clamped as it grows, so reversing at a limit responds at once.
    requestedSize = host.clampFontSize(requestedSize * getPinchZoomFactor(deltaY, event.deltaMode))
    const size = host.clampFontSize(startSize + Math.round(requestedSize - startSize))
    if (size !== host.getFontSize(pane)) {
      host.setFontSize(pane, size)
    }
  }

  // Capture: xterm scrolls or reports this event to the program.
  container.addEventListener('wheel', onWheel, { capture: true, passive: false })
  return () => container.removeEventListener('wheel', onWheel, { capture: true })
}
