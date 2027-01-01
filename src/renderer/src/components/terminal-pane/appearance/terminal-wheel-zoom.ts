import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { getPinchZoomFactor } from '@/lib/editor/view-state/image-viewer-zoom'

const GESTURE_IDLE_MS = 300
// A scroll covers far more distance than a pinch.
const CMD_SCROLL_DAMPING = 5

type TerminalWheelZoomHost = {
  getPanes: () => ManagedPane[]
  getFontSize: (pane: ManagedPane) => number
  setFontSize: (pane: ManagedPane, size: number) => void
  minFontSize: number
  maxFontSize: number
}

type ZoomGesture = {
  leafId: string
  startSize: number
  /** The size the gesture asks for; the font follows in whole pixels from where it started. */
  requestedSize: number
  appliedSize: number
}

/** Trackpad pinch and Cmd+scroll zoom the pane under the pointer. macOS only: elsewhere Ctrl+wheel already reaches the zoom command. */
export function installTerminalWheelZoom(
  container: HTMLElement,
  host: TerminalWheelZoomHost
): () => void {
  let gesture: ZoomGesture | null = null
  let lastWheelAt = -Infinity

  const onWheel = (event: WheelEvent): void => {
    const continues = event.timeStamp - lastWheelAt <= GESTURE_IDLE_MS
    lastWheelAt = event.timeStamp
    // Pinch arrives as Ctrl+wheel.
    if (!event.ctrlKey && !event.metaKey) {
      gesture = null
      return
    }
    // Cmd pressed while a scroll still coasts is the start of a shortcut, not a zoom.
    if (continues && !gesture && !event.ctrlKey) {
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
    event.preventDefault()
    event.stopPropagation()
    const currentSize = host.getFontSize(pane)
    // Start over in another pane, or when the keyboard changed the size meanwhile.
    if (!continues || gesture?.leafId !== pane.leafId || gesture.appliedSize !== currentSize) {
      gesture = {
        leafId: pane.leafId,
        startSize: currentSize,
        requestedSize: currentSize,
        appliedSize: currentSize
      }
    }
    const { startSize } = gesture
    const deltaY = event.ctrlKey ? event.deltaY : event.deltaY / CMD_SCROLL_DAMPING
    // A configured size may lie outside the limits; zoom from there instead of snapping. Clamping as it
    // grows makes reversing at a limit respond at once.
    const smallest = Math.min(host.minFontSize, startSize)
    const largest = Math.max(host.maxFontSize, startSize)
    gesture.requestedSize = Math.max(
      smallest,
      Math.min(largest, gesture.requestedSize * getPinchZoomFactor(deltaY, event.deltaMode))
    )
    // Rounding from a fractional start can step past a limit.
    const size = Math.max(
      smallest,
      Math.min(largest, startSize + Math.round(gesture.requestedSize - startSize))
    )
    if (size !== currentSize) {
      gesture.appliedSize = size
      host.setFontSize(pane, size)
    }
  }

  // Capture: xterm scrolls or reports this event to the program.
  container.addEventListener('wheel', onWheel, { capture: true, passive: false })
  return () => container.removeEventListener('wheel', onWheel, { capture: true })
}
