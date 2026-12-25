import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import { registerAgentInputSuspension } from '../input/agent-input-injection'
import { sendGuestCdpCommand } from './guest-cdp-command'

it('delivers CDP pointer commands when a tool-key policy cannot acknowledge, but refuses keyboard input', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the command path reads only these members.
  const guest = {
    id: 3,
    isDestroyed: () => false,
    isCrashed: () => false,
    setIgnoreMenuShortcuts: () => {},
    isOffscreen: () => false,
    debugger: { sendCommand: async () => ({ ok: true }) }
  } as unknown as WebContents
  const unavailable = new Error('key policy unavailable')
  const dispose = registerAgentInputSuspension(guest, async () => {
    throw unavailable
  })
  try {
    await expect(
      sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: 20,
        y: 30
      })
    ).resolves.toEqual({ ok: true })
    await expect(
      sendGuestCdpCommand(guest, 'Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'g'
      })
    ).rejects.toBe(unavailable)
  } finally {
    dispose()
  }
})

it('routes visible desktop mouse moves and clicks into nested cross-site frames without offscreen hover leaves (#81461)', async () => {
  const calls: { method: string; params: Record<string, unknown>; sessionId?: string }[] = []
  const ownerQuad = (x1: number, y1: number, x2: number, y2: number) => [
    x1,
    y1,
    x2,
    y1,
    x2,
    y2,
    x1,
    y2
  ]
  const sendCommand = async (
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string
  ): Promise<unknown> => {
    calls.push({ method, params, sessionId })
    switch (method) {
      case 'Target.getTargets':
        return {
          targetInfos: [
            { targetId: 'outer-oopif', type: 'iframe', parentFrameId: 'main' },
            { targetId: 'inner-oopif', type: 'iframe', parentFrameId: 'outer-oopif' }
          ]
        }
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main' } } }
      case 'Target.attachToTarget':
        return {
          sessionId: params.targetId === 'outer-oopif' ? 'outer-sess' : 'inner-sess'
        }
      case 'Page.getLayoutMetrics':
        return { cssVisualViewport: { pageX: 0, pageY: 0 } }
      case 'DOM.getNodeForLocation':
        return { backendNodeId: sessionId === undefined ? 10 : 20 }
      case 'DOM.describeNode':
        if (sessionId === undefined) {
          return { node: { nodeName: 'IFRAME', frameId: 'outer-oopif' } }
        }
        if (sessionId === 'outer-sess') {
          return { node: { nodeName: 'IFRAME', frameId: 'inner-oopif' } }
        }
        return { node: { nodeName: 'INPUT' } }
      case 'DOM.getBoxModel': {
        const isOuter = params.backendNodeId === 10
        const quad = isOuter ? ownerQuad(100, 50, 400, 350) : ownerQuad(20, 30, 220, 230)
        const size = isOuter ? 300 : 200
        return { model: { content: quad, border: quad, width: size, height: size } }
      }
      default:
        return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only these WebContents members.
  const guest = {
    id: 42,
    isDestroyed: () => false,
    isCrashed: () => false,
    setIgnoreMenuShortcuts: () => {},
    isOffscreen: () => false,
    mainFrame: {
      processId: 1,
      origin: 'http://127.0.0.1:4000',
      framesInSubtree: [
        { processId: 1, origin: 'http://127.0.0.1:4000' },
        { processId: 2, origin: 'http://localhost:4000' }
      ]
    },
    debugger: { sendCommand }
  } as unknown as WebContents

  await sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: 150,
    y: 120,
    button: 'none',
    buttons: 0
  })
  await sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: 150,
    y: 120,
    button: 'left',
    buttons: 1,
    clickCount: 1
  })
  await sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: 150,
    y: 120,
    button: 'left',
    buttons: 0,
    clickCount: 1
  })

  const dispatched = calls.filter((call) => call.method === 'Input.dispatchMouseEvent')
  expect(dispatched).toEqual([
    {
      method: 'Input.dispatchMouseEvent',
      sessionId: 'inner-sess',
      params: { type: 'mouseMoved', x: 30, y: 40, button: 'none', buttons: 0 }
    },
    {
      method: 'Input.dispatchMouseEvent',
      sessionId: 'inner-sess',
      params: { type: 'mousePressed', x: 30, y: 40, button: 'left', buttons: 1, clickCount: 1 }
    },
    {
      method: 'Input.dispatchMouseEvent',
      sessionId: 'inner-sess',
      params: { type: 'mouseReleased', x: 30, y: 40, button: 'left', buttons: 0, clickCount: 1 }
    }
  ])
})
