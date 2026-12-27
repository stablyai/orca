import type { WebContents } from 'electron'
import { cdpPointerButtonMask, normalizeCdpPointerButton } from './cdp-pointer-targets'
import type { PointerRoute } from './cross-site-frame-wheel-flush'
import { onForgetGuestFrameSessions } from './guest-frame-input-sessions'

/** `pressedFrameId` took the press; held events move to its parent once it is removed. */
type PressedRoute = PointerRoute & { pressedFrameId: string | undefined }

// A press keeps its frame until release, as Chromium's mouse capture does for a drag.
const pressedRouteByGuest = new WeakMap<WebContents, PressedRoute>()

onForgetGuestFrameSessions((webContents) => {
  const pressed = pressedRouteByGuest.get(webContents)
  if (pressed) {
    pressedRouteByGuest.set(webContents, { ...pressed, sessions: [] })
  }
})

export function isButtonHeld(params: Record<string, unknown>): boolean {
  return typeof params.buttons === 'number' && params.buttons !== 0
}

/** A press while another button is still held joins that button's capture, as a chord does. */
function isChordPress(params: Record<string, unknown>): boolean {
  const own = cdpPointerButtonMask(normalizeCdpPointerButton(String(params.button)))
  return typeof params.buttons === 'number' && (params.buttons & ~own) !== 0
}

/** The pressed route that captures this event, if any. */
export function capturingRoute(
  webContents: WebContents,
  params: Record<string, unknown>
): PressedRoute | null {
  const { type } = params
  const isCaptured =
    type === 'mouseReleased' ||
    (type === 'mouseMoved' && isButtonHeld(params)) ||
    (type === 'mousePressed' && isChordPress(params))
  return (isCaptured && pressedRouteByGuest.get(webContents)) || null
}

export function isPressHeldInFrame(webContents: WebContents, frameId: string): boolean {
  return pressedRouteByGuest.get(webContents)?.pressedFrameId === frameId
}

/** Ends a revoked press's capture; returns which of the still held `buttons` are held in its frame. */
export function endPressCapture(
  webContents: WebContents,
  frameId: string | undefined,
  buttons: number
): number {
  if (pressedRouteByGuest.get(webContents)?.pressedFrameId !== frameId) {
    // A later press took the capture to another frame, and its button with it.
    return 0
  }
  if (buttons === 0) {
    pressedRouteByGuest.delete(webContents)
  }
  return buttons
}

/** Sends a press or a captured event over `route`, which captures the next ones until release. */
export async function sendCapturingInput(
  webContents: WebContents,
  route: PointerRoute,
  captured: PressedRoute | null,
  params: Record<string, unknown>,
  send: () => Promise<unknown>
): Promise<unknown> {
  const before = pressedRouteByGuest.get(webContents)
  const own: PressedRoute = {
    ...route,
    pressedFrameId:
      captured && params.type !== 'mousePressed' ? captured.pressedFrameId : route.frameIds.at(-1)
  }
  // Set at the send, so a late reply can't bring back a capture that cleanup ended meanwhile.
  // Keeps the remapped or reattached frames, so later held events don't repeat the recovery.
  pressedRouteByGuest.set(webContents, own)
  const isCurrent = (): boolean => pressedRouteByGuest.get(webContents) === own
  try {
    const result = await send()
    if (params.type === 'mouseReleased' && !isButtonHeld(params) && isCurrent()) {
      pressedRouteByGuest.delete(webContents)
    }
    return result
  } catch (error) {
    // Only delivered input moves the capture: a refused release keeps it for cleanup's release.
    if (isCurrent()) {
      if (before) {
        pressedRouteByGuest.set(webContents, before)
      } else {
        pressedRouteByGuest.delete(webContents)
      }
    }
    throw error
  }
}
