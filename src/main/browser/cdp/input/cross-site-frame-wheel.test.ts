import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import { sendOffscreenPagePointerInput } from './offscreen-frame-pointer-route'

// A wheel over a cross-site frame scrolls that frame, once, in its own session.

type Sent = { method: string; params: Record<string, unknown>; sessionId?: string }

/** A page whose point (100, 200) is over a cross-site iframe at (10, 50) in the viewport. */
function fakeBrowser(evaluateResponse: unknown = {}) {
  const sent: Sent[] = []
  const send = async (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> => {
    sent.push({ method, params, sessionId })
    switch (method) {
      case 'Target.getTargets':
        return { targetInfos: [{ targetId: 'oopif', type: 'iframe', parentFrameId: 'main' }] }
      case 'Target.attachToTarget':
        return { sessionId: 'frame-session' }
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main' } } }
      case 'Page.getLayoutMetrics':
        return { cssVisualViewport: { pageX: 0, pageY: 0 } }
      case 'DOM.getNodeForLocation':
        return { backendNodeId: sessionId ? 2 : 1 }
      case 'DOM.describeNode':
        return {
          node: sessionId ? { nodeName: 'DIV' } : { nodeName: 'IFRAME', frameId: 'oopif' }
        }
      case 'DOM.getBoxModel': {
        const quad = [10, 50, 410, 50, 410, 450, 10, 450]
        return { model: { content: quad, border: quad, width: 400, height: 400 } }
      }
      case 'Runtime.evaluate':
        return evaluateResponse
      default:
        return {}
    }
  }
  return { sent, send }
}

const wheel = { type: 'mouseWheel', x: 100, y: 200, deltaX: 5, deltaY: 600, buttons: 0 }

function expectFrameScroll(sent: Sent[]): void {
  const evaluated = sent.filter((s) => s.method === 'Runtime.evaluate')
  expect(evaluated).toHaveLength(1)
  expect(evaluated[0].sessionId).toBe('frame-session')
  // The frame-local point is (100 - 10, 200 - 50).
  expect(String(evaluated[0].params.expression)).toContain('{"x":90,"y":150,"dx":5,"dy":600}')
  expect(
    sent.some((s) => s.method === 'Input.dispatchMouseEvent' && s.params.type === 'mouseWheel')
  ).toBe(false)
}

describe('wheel over a cross-site frame', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('scrolls inside the frame session on an offscreen page and sends no native wheel', async () => {
    const { sent, send } = fakeBrowser()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only `id` and keys WeakMaps by the guest.
    const guest = { id: 9001 } as unknown as WebContents
    await sendOffscreenPagePointerInput(guest, send, wheel)
    expectFrameScroll(sent)
  })

  it('takes the frame route on a visible page too', async () => {
    const { sent, send } = fakeBrowser()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the command path reads only these members.
    const guest = {
      id: 9002,
      isDestroyed: () => false,
      isCrashed: () => false,
      setIgnoreMenuShortcuts: () => {},
      isOffscreen: () => false,
      debugger: { sendCommand: send }
    } as unknown as WebContents
    await sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', wheel)
    expectFrameScroll(sent)
  })

  it('rejects when the scroll expression throws in the frame', async () => {
    const { send } = fakeBrowser({
      result: { type: 'object' },
      exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: blocked' } }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only `id` and keys WeakMaps by the guest.
    const guest = { id: 9003 } as unknown as WebContents
    await expect(sendOffscreenPagePointerInput(guest, send, wheel)).rejects.toThrow(
      'TypeError: blocked'
    )
  })
})
