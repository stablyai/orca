import type { WebContents } from 'electron'
import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import { acquireElectronDebugger } from '../debugger/electron-debugger-lease'
import { sendOffscreenPagePointerInput } from './offscreen-frame-pointer-route'

const QUAD = [100, 100, 300, 100, 300, 200, 100, 200]

/** A desktop tab whose only frame is cross-site; detaching the debugger ends the frame's session. */
function desktopTabWithCrossSiteFrame() {
  const mouseEvents: string[] = []
  let attached = false
  let attachments = 0
  const guestDebugger = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
      attachments += 1
    },
    detach: () => {
      attached = false
    }
  })
  const send = async (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> => {
    if (sessionId && sessionId !== `frame-${attachments}`) {
      throw new Error('Session with given id not found.')
    }
    switch (method) {
      case 'Input.dispatchMouseEvent':
        mouseEvents.push(
          `${sessionId ? 'frame' : 'page'} ${String(params.type)} ${String(params.x)},${String(params.y)} buttons=${String(params.buttons)}`
        )
        return {}
      case 'Target.getTargets':
        return { targetInfos: [{ targetId: 'embed', type: 'iframe', parentFrameId: 'main' }] }
      case 'Target.attachToTarget':
        return { sessionId: `frame-${attachments}` }
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main' } } }
      case 'Page.getLayoutMetrics':
        return { cssVisualViewport: { pageX: 0, pageY: 0, scale: 1 } }
      case 'DOM.getNodeForLocation':
      case 'DOM.getFrameOwner':
        return { backendNodeId: 1 }
      case 'DOM.describeNode':
        return {
          node: sessionId ? { nodeName: 'INPUT' } : { nodeName: 'IFRAME', frameId: 'embed' }
        }
      case 'DOM.getBoxModel':
        return { model: { content: QUAD, border: QUAD, width: 200, height: 100 } }
      default:
        return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing and the lease read only these WebContents members.
  const guest = {
    id: 81_461,
    isDestroyed: () => false,
    isOffscreen: () => false,
    debugger: guestDebugger
  } as unknown as WebContents
  return { guest, send, mouseEvents }
}

// #81461: a stray button-less move ends the drag in the frame, or shows it to the page around it.
it('keeps a held drag in its cross-site frame when each event attaches the debugger anew', async () => {
  const { guest, send, mouseEvents } = desktopTabWithCrossSiteFrame()
  const events = [
    { type: 'mousePressed', x: 110, y: 120, buttons: 1 },
    { type: 'mouseMoved', x: 150, y: 120, buttons: 1 },
    { type: 'mouseMoved', x: 400, y: 120, buttons: 1 },
    { type: 'mouseReleased', x: 400, y: 120, buttons: 0 }
  ]
  for (const event of events) {
    const lease = acquireElectronDebugger(guest)
    try {
      await sendOffscreenPagePointerInput(guest, send, { ...event, button: 'left' })
    } finally {
      lease.release()
    }
  }
  const press = mouseEvents.indexOf('frame mousePressed 10,20 buttons=1')
  expect(mouseEvents.slice(press)).toEqual([
    'frame mousePressed 10,20 buttons=1',
    'frame mouseMoved 50,20 buttons=1',
    'frame mouseMoved 300,20 buttons=1',
    'frame mouseReleased 300,20 buttons=0'
  ])
})
