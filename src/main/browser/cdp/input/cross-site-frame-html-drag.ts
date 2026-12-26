import type { WebContents } from 'electron'
import {
  onForgetGuestFrameSessions,
  readRecord,
  settle,
  type GuestSessionCdpSender
} from './guest-frame-input-sessions'
import { withAgentInputInjection } from './agent-input-injection'
import { assertFrameSessionLive, endWithFrameSession } from './cross-site-frame-session-end'
import { unlessDialogOpens } from './page-dialog-wait'
import { isPressHeldInFrame } from './pressed-pointer-route'
import { CANCELLING_MOUSE_RELEASE } from '../../routing/input-ownership/remote-cli-page-admission'

// Chromium keeps a CDP drag out of the OS only when its press came through the page's own session, so
// Orca intercepts a drag that its press started in a cross-site frame and delivers it itself.

/** The frame under the pointer and the point in it; no frame or session for the page itself. */
type FrameDragTarget = {
  frameId: string | undefined
  sessionId: string | undefined
  x: number
  y: number
}
type FrameDrag = { frameId: string; data: unknown; over: FrameDragTarget | null }

const dragByGuest = new WeakMap<WebContents, FrameDrag>()
const orcaInterceptions = new WeakMap<WebContents, number>()
const clientInterceptions = new WeakSet<WebContents>()
/** Where the latest held move went while a client intercepts drags: the frame its drag starts in. */
const clientDragSources = new WeakMap<WebContents, FrameDragTarget & { sessionId: string }>()

onForgetGuestFrameSessions((webContents) => {
  clientInterceptions.delete(webContents)
  clientDragSources.delete(webContents)
})

/** A client that intercepts drags itself also delivers them, so Orca leaves its setting alone. */
export function noteClientDragInterception(
  webContents: WebContents,
  method: string,
  params: Record<string, unknown>,
  sessionId: string | undefined
): void {
  if (method !== 'Input.setInterceptDrags' || sessionId) {
    return
  }
  if (params.enabled === true) {
    clientInterceptions.add(webContents)
  } else {
    clientInterceptions.delete(webContents)
  }
}

export function isOrcaInterceptedDrag(webContents: WebContents, method: string): boolean {
  return (
    method === 'Input.dragIntercepted' &&
    orcaInterceptions.has(webContents) &&
    !clientInterceptions.has(webContents)
  )
}

export function forgetFrameDrag(webContents: WebContents): void {
  dragByGuest.delete(webContents)
  clientDragSources.delete(webContents)
}

/** Takes the open drag that started in the frame, and returns the event that ends it there. */
export function takeFrameDragCancel(
  webContents: WebContents,
  frameId: string | undefined
): Record<string, unknown> | null {
  const drag = dragByGuest.get(webContents)
  if (!drag || drag.frameId !== frameId) {
    return null
  }
  dragByGuest.delete(webContents)
  return dragCancelOf(drag.data)
}

function dragCancelOf(data: unknown): Record<string, unknown> {
  return { type: 'dragCancel', x: -1, y: -1, data }
}

/** Cancels a press in the frame that took it (the page without a session); `buttons` stay held there. */
export async function cancelPressInFrame(
  send: GuestSessionCdpSender,
  sessionId: string | undefined,
  dragCancel: Record<string, unknown> | null,
  buttons: number
): Promise<void> {
  if (dragCancel) {
    // The frame takes no mouse input until its drag ends.
    await settle(send('Input.dispatchDragEvent', dragCancel, sessionId))
  }
  const events: Record<string, unknown>[] = [{ ...CANCELLING_MOUSE_RELEASE, buttons }]
  if (buttons === 0) {
    // Clear implicit pointer capture in Chromium without delivering a click to the captured control.
    events.push({ type: 'mouseMoved', x: -1, y: -1, button: 'none', buttons: 0 })
  }
  // Bounded, as a hung frame may never answer and would hold the page's queue.
  await Promise.all(
    events.map((event) => settle(send('Input.dispatchMouseEvent', event, sessionId)))
  )
}

/**
 * A client ends its drag on the page, which leaves the drag open in the cross-site frame it started
 * in, and that frame takes no more mouse input. Returns the step that ends it there too.
 */
export function takeClientDragEnd(
  webContents: WebContents,
  method: string,
  params: Record<string, unknown>,
  sessionId: string | undefined
): (() => Promise<void>) | null {
  const source = clientDragSources.get(webContents)
  if (
    !source ||
    sessionId ||
    method !== 'Input.dispatchDragEvent' ||
    (params.type !== 'drop' && params.type !== 'dragCancel')
  ) {
    return null
  }
  clientDragSources.delete(webContents)
  const send = endWithFrameSession(webContents, (command, input, inputSessionId) =>
    webContents.debugger.sendCommand(command, input, inputSessionId)
  )
  const cancel = { ...params, type: 'dragCancel', x: source.x, y: source.y }
  return () =>
    withAgentInputInjection(webContents, () => send(method, cancel, source.sessionId), {
      keyboard: false
    }).then(
      () => undefined,
      () => undefined
    )
}

/** Runs a held move with drags intercepted, and returns the data of the one it started. */
async function interceptDrag(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string,
  move: () => Promise<unknown>
): Promise<unknown> {
  const guestDebugger = webContents.debugger
  let data: unknown = null
  const onMessage = (_event: unknown, method: string, params: Record<string, unknown>): void => {
    if (method === 'Input.dragIntercepted') {
      data = readRecord(params, 'data')
    }
  }
  guestDebugger.on('message', onMessage)
  orcaInterceptions.set(webContents, (orcaInterceptions.get(webContents) ?? 0) + 1)
  try {
    await send('Input.setInterceptDrags', { enabled: true })
    await move()
    // The drag can follow the move's reply, but never the frame's next one.
    await settle(
      unlessDialogOpens(webContents, () => send('Page.getLayoutMetrics', {}, sessionId)),
      'long'
    )
    return data
  } finally {
    guestDebugger.removeListener('message', onMessage)
    const others = (orcaInterceptions.get(webContents) ?? 1) - 1
    if (others > 0) {
      orcaInterceptions.set(webContents, others)
    } else {
      orcaInterceptions.delete(webContents)
      if (!clientInterceptions.has(webContents)) {
        await send('Input.setInterceptDrags', { enabled: false }).catch(() => {})
      }
    }
  }
}

/**
 * Input of a press captured by a cross-site frame; false leaves the event for the caller to send.
 * `findTarget` locates what the pointer is over, or null when the page can't tell.
 */
export async function sendFrameDragInput(
  webContents: WebContents,
  { send, sendInput }: { send: GuestSessionCdpSender; sendInput: GuestSessionCdpSender },
  source: FrameDragTarget & { frameId: string; sessionId: string },
  params: Record<string, unknown>,
  findTarget: () => Promise<FrameDragTarget | null>
): Promise<boolean> {
  const { type, modifiers } = params
  const sendDrag = (
    dragType: string,
    data: unknown,
    { sessionId, x, y }: FrameDragTarget
  ): Promise<unknown> =>
    sendInput(
      'Input.dispatchDragEvent',
      { type: dragType, x, y, data, ...(typeof modifiers === 'number' ? { modifiers } : {}) },
      sessionId
    )
  const started = dragByGuest.get(webContents)
  const drag = started?.frameId === source.frameId ? started : null
  if (drag) {
    // The drag ends with its source frame, so the caller must route again without it.
    await assertFrameSessionLive(send, source.sessionId)
  }
  if (type === 'mouseReleased') {
    if (drag) {
      const target = params.button === 'none' ? null : await findTarget()
      if (target) {
        await sendDrag('drop', drag.data, target)
      }
      // Only a drop on the source's own frame ends the drag there too.
      if (target?.frameId !== source.frameId) {
        await sendDrag('dragCancel', drag.data, source)
      }
      dragByGuest.delete(webContents)
    }
    // The frame still waits for its button to come up.
    return false
  }
  if (type !== 'mouseMoved') {
    return false
  }
  let moving = drag
  if (!moving) {
    if (clientInterceptions.has(webContents)) {
      clientDragSources.set(webContents, source)
      return false
    }
    const data = await interceptDrag(webContents, send, source.sessionId, () =>
      sendInput('Input.dispatchMouseEvent', params, source.sessionId)
    )
    if (!data) {
      return true
    }
    if (!isPressHeldInFrame(webContents, source.frameId)) {
      // The press ended while its drag was starting, so the frame ignored the release.
      await cancelPressInFrame(send, source.sessionId, dragCancelOf(data), 0)
      return true
    }
    moving = { frameId: source.frameId, data, over: null }
    dragByGuest.set(webContents, moving)
  }
  const target = await findTarget()
  if (target) {
    const entered = moving.over !== null && moving.over.frameId === target.frameId
    await sendDrag(entered ? 'dragOver' : 'dragEnter', moving.data, target)
    moving.over = target
  }
  return true
}
