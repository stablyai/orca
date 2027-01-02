import type { WebContents } from 'electron'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { acquireElectronDebugger } from '../debugger/electron-debugger-lease'
import { commitGuestMouseEvent, sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import { runWithRemoteCliPageAdmission } from '../../routing/input-ownership/remote-cli-page-admission'
import { noteClientFrameSession } from './guest-frame-input-sessions'
import { releaseHeldPageInput } from './held-page-input-release'
import { sendOffscreenPagePointerInput } from './offscreen-frame-pointer-route'

const QUAD = [100, 100, 300, 100, 300, 200, 100, 200]

/** A desktop tab whose only frame is cross-site; detaching the debugger or removing the frame ends its session. */
function desktopTabWithCrossSiteFrame({ hasDraggable = false } = {}) {
  const mouseEvents: string[] = []
  let interceptsDrags = false
  let attached = false
  let removed = false
  let answersOwnerCheck = true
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
    if (sessionId && (removed || sessionId !== `frame-${attachments}`)) {
      throw new Error('Session with given id not found.')
    }
    switch (method) {
      case 'Input.dispatchMouseEvent':
        mouseEvents.push(
          `${sessionId ? 'frame' : 'page'} ${String(params.type)} ${String(params.x)},${String(params.y)} buttons=${String(params.buttons)}`
        )
        if (hasDraggable && interceptsDrags && sessionId && params.type === 'mouseMoved') {
          guestDebugger.emit('message', {}, 'Input.dragIntercepted', { data: { items: [] } })
        }
        return {}
      case 'Input.setInterceptDrags':
        interceptsDrags = params.enabled === true
        return {}
      case 'Input.dispatchDragEvent':
        mouseEvents.push(
          `${sessionId ? 'frame' : 'page'} ${String(params.type)} ${String(params.x)},${String(params.y)}`
        )
        return {}
      case 'Target.getTargets':
        return {
          targetInfos: removed ? [] : [{ targetId: 'embed', type: 'iframe', parentFrameId: 'main' }]
        }
      case 'Target.attachToTarget':
        return { sessionId: `frame-${attachments}` }
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main' } } }
      case 'Page.getLayoutMetrics':
        return { cssVisualViewport: { pageX: 0, pageY: 0, scale: 1 } }
      case 'DOM.getNodeForLocation':
        return { backendNodeId: Number(params.x) >= 100 && !removed ? 1 : 2 }
      case 'DOM.getFrameOwner':
        if (!answersOwnerCheck) {
          return await new Promise(() => {})
        }
        if (removed) {
          throw new Error('Frame with the given id was not found.')
        }
        return { backendNodeId: 1 }
      case 'DOM.describeNode':
        return {
          node:
            sessionId || params.backendNodeId !== 1
              ? { nodeName: 'INPUT' }
              : { nodeName: 'IFRAME', frameId: 'embed' }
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
    setIgnoreMenuShortcuts: () => {},
    debugger: Object.assign(guestDebugger, { sendCommand: send })
  } as unknown as WebContents
  const removeFrame = (options = { answersOwnerCheck: true }): void => {
    removed = true
    answersOwnerCheck = options.answersOwnerCheck
  }
  return { guest, send, mouseEvents, removeFrame }
}

type MouseEventParams = { type: string; x: number; y: number; buttons: number; deltaY?: number }

async function sendEachWithItsOwnLease(
  { guest, send }: ReturnType<typeof desktopTabWithCrossSiteFrame>,
  events: MouseEventParams[]
): Promise<void> {
  for (const event of events) {
    const lease = acquireElectronDebugger(guest)
    try {
      await sendOffscreenPagePointerInput(guest, send, { ...event, button: 'left' })
    } finally {
      lease.release()
    }
  }
}

// #81461: a stray button-less move ends the drag in the frame, or shows it to the page around it.
it('keeps a held drag in its cross-site frame when each event attaches the debugger anew', async () => {
  const tab = desktopTabWithCrossSiteFrame()
  await sendEachWithItsOwnLease(tab, [
    { type: 'mousePressed', x: 110, y: 120, buttons: 1 },
    { type: 'mouseMoved', x: 150, y: 120, buttons: 1 },
    { type: 'mouseMoved', x: 400, y: 120, buttons: 1 },
    { type: 'mouseReleased', x: 400, y: 120, buttons: 0 }
  ])
  const press = tab.mouseEvents.indexOf('frame mousePressed 10,20 buttons=1')
  expect(tab.mouseEvents.slice(press)).toEqual([
    'frame mousePressed 10,20 buttons=1',
    'frame mouseMoved 50,20 buttons=1',
    'frame mouseMoved 300,20 buttons=1',
    'frame mouseReleased 300,20 buttons=0'
  ])
})

// Left to Chromium, this drag goes to the OS, waits there for the user's mouse and keeps Orca from quitting.
it('delivers a drag that a client starts on the session of a cross-site frame', async () => {
  const { guest, mouseEvents } = desktopTabWithCrossSiteFrame({ hasDraggable: true })
  const lease = acquireElectronDebugger(guest)
  noteClientFrameSession(guest, 'Target.attachedToTarget', {
    sessionId: 'frame-1',
    targetInfo: { targetId: 'embed' }
  })
  for (const event of [
    { type: 'mousePressed', x: 10, y: 20, buttons: 1 },
    { type: 'mouseMoved', x: 50, y: 20, buttons: 1 },
    { type: 'mouseMoved', x: 80, y: 20, buttons: 1 },
    { type: 'mouseReleased', x: 80, y: 20, buttons: 0 }
  ]) {
    const params = { ...event, button: 'left' }
    await sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', params, 'frame-1')
  }
  lease.release()
  expect(mouseEvents).toEqual([
    'frame mousePressed 10,20 buttons=1',
    'frame mouseMoved 50,20 buttons=1',
    'frame dragEnter 50,20',
    'frame dragOver 80,20',
    'frame drop 80,20',
    'frame mouseReleased 80,20 buttons=0'
  ])
})

it('keeps a drag on the page when a wheel lands in a cross-site frame', async () => {
  const tab = desktopTabWithCrossSiteFrame()
  await sendEachWithItsOwnLease(tab, [
    { type: 'mousePressed', x: 10, y: 120, buttons: 1 },
    { type: 'mouseMoved', x: 20, y: 120, buttons: 1 },
    { type: 'mouseWheel', x: 150, y: 120, buttons: 1, deltaY: 40 },
    { type: 'mouseReleased', x: 150, y: 120, buttons: 0 }
  ])
  expect(tab.mouseEvents).toEqual([
    'page mousePressed 10,120 buttons=1',
    'page mouseMoved 20,120 buttons=1',
    'frame mouseWheel 50,20 buttons=1',
    'frame mouseMoved 50,20 buttons=1',
    'page mouseReleased 150,120 buttons=0'
  ])
})

// #81461: any wait between the focus guard's answer and the press ends a composition the user starts in it.
it('routes a press before its focus guard answers, then sends it at once or not at all', async () => {
  const tab = desktopTabWithCrossSiteFrame()
  const lease = acquireElectronDebugger(tab.guest)
  const press = { type: 'mousePressed', x: 110, y: 120, button: 'left', buttons: 1 }
  const presses = (): string[] => tab.mouseEvents.filter((event) => event.includes('mousePressed'))

  const refused = commitGuestMouseEvent(tab.guest, press, () =>
    Promise.reject(new Error('composing'))
  )
  await expect(refused).rejects.toThrow('composing')
  expect(presses()).toEqual([])

  await commitGuestMouseEvent(tab.guest, press, async (deliver) => {
    const sent = deliver()
    expect(presses()).toEqual(['frame mousePressed 10,20 buttons=1'])
    await sent
  })

  let guardsTaken = 0
  await commitGuestMouseEvent(tab.guest, press, async (deliver) => {
    guardsTaken += 1
    tab.removeFrame()
    await deliver()
  })
  expect(guardsTaken).toBe(2)
  expect(presses()).toHaveLength(1)
  lease.release()
})

it('sends no press to the page when it cannot tell whether the pressed frame was removed', async () => {
  vi.useFakeTimers()
  try {
    const tab = desktopTabWithCrossSiteFrame()
    const lease = acquireElectronDebugger(tab.guest)
    const press = { type: 'mousePressed', x: 110, y: 120, button: 'left', buttons: 1 }
    const pressed = commitGuestMouseEvent(tab.guest, press, async (deliver) => {
      tab.removeFrame({ answersOwnerCheck: false })
      await deliver()
    })
    const refused = expect(pressed).rejects.toMatchObject({
      code: 'browser_input_target_unavailable'
    })
    await vi.advanceTimersByTimeAsync(10_000)
    await refused
    expect(tab.mouseEvents.filter((event) => event.includes('mousePressed'))).toEqual([])
    lease.release()
  } finally {
    vi.useRealTimers()
  }
})

// #81461: sent anywhere else, the release leaves the button down in the frame that took the press.
it('releases a revoked host press in its own frame after a later press outside it', async () => {
  const { guest, mouseEvents } = desktopTabWithCrossSiteFrame()
  const lease = acquireElectronDebugger(guest)
  const press = (x: number, button: string, buttons: number): Promise<unknown> =>
    sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y: 120,
      button,
      buttons
    })
  const host = new AbortController()
  const { promise: released, resolve } = Promise.withResolvers<void>()
  await runWithRemoteCliPageAdmission(
    guest.id,
    () => {},
    () => press(110, 'left', 1),
    {
      hostRevoked: host.signal,
      releaseHeld: (release) =>
        releaseHeldPageInput(guest, release, async () => () => {}).finally(resolve)
    }
  )
  await press(10, 'right', 2)
  mouseEvents.length = 0

  host.abort()
  await released
  expect(mouseEvents).toEqual([
    'frame mouseReleased -1,-1 buttons=0',
    'frame mouseMoved -1,-1 buttons=0'
  ])
  lease.release()
})
