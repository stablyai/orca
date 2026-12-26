import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'

import { runWithRemoteCliPageAdmission } from '../../routing/input-ownership/remote-cli-page-admission'
import { releaseHeldPageInput } from './guest-direct-key-input'
import { cdpPointerStateFor, pressCdpPointerButton } from './cdp-pointer-input'

function visibleTab(stalledInput?: string) {
  let outerTarget = false
  let stalled = false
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
    const detached = stalled && stalledInput === 'detached'
    if (detached && sessionId === 'inner-sess' && method === 'Input.dispatchMouseEvent') {
      throw new Error('Session with given id not found')
    }
    calls.push({ method, params, sessionId })
    if (
      stalled &&
      sessionId === 'inner-sess' &&
      method === 'Input.dispatchMouseEvent' &&
      params.type === stalledInput
    ) {
      return new Promise(() => {})
    }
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
          sessionId:
            params.targetId === 'outer-oopif' ? 'outer-sess' : detached ? 'new-inner' : 'inner-sess'
        }
      case 'Page.getLayoutMetrics':
        if (stalled && sessionId === 'inner-sess') {
          return new Promise(() => {})
        }
        return { cssVisualViewport: { pageX: 0, pageY: 0 } }
      case 'DOM.getNodeForLocation':
        return { backendNodeId: sessionId === undefined ? 10 : 20 }
      case 'DOM.describeNode':
        if (sessionId === undefined) {
          return { node: { nodeName: 'IFRAME', frameId: 'outer-oopif' } }
        }
        if (sessionId === 'outer-sess' && !outerTarget) {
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
    debugger: { sendCommand, isAttached: () => true }
  } as unknown as WebContents

  return {
    guest,
    calls,
    aimAtOuter: (value: boolean) => {
      outerTarget = value
    },
    stallInner: () => {
      stalled = true
    }
  }
}

it('routes visible desktop mouse moves and clicks into nested cross-site frames without offscreen hover leaves (#81461)', async () => {
  const { guest, calls } = visibleTab()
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

it.each(['layout', 'mouseReleased', 'mouseMoved', 'detached', 'explicit', 'local-cli'])(
  'revoking a press retires it without taking over a later drag (%s)',
  async (stalledInput) => {
    const { guest, calls, aimAtOuter, stallInner } = visibleTab(stalledInput)
    const host = new AbortController()
    const mouse = (type: string, button: string, buttons: number) =>
      sendGuestCdpCommand(guest, 'Input.dispatchMouseEvent', {
        type,
        x: 150,
        y: 120,
        button,
        buttons,
        clickCount: 1
      })
    const agent = cdpPointerStateFor(guest, 'agent')
    const cleanup = Promise.withResolvers<void>()
    if (stalledInput !== 'local-cli') {
      pressCdpPointerButton(agent, 'left')
    }
    await runWithRemoteCliPageAdmission(
      guest.id,
      () => {},
      () =>
        stalledInput === 'explicit'
          ? sendGuestCdpCommand(
              guest,
              'Input.dispatchMouseEvent',
              {
                type: 'mousePressed',
                x: 30,
                y: 40,
                button: 'left',
                buttons: 1
              },
              'client-sess'
            )
          : mouse('mousePressed', 'left', 1),
      {
        hostRevoked: host.signal,
        inPageTurn: async (work) => {
          await work()
          cleanup.resolve()
        },
        releaseHeld: (release) => releaseHeldPageInput(guest, release, async () => () => {})
      }
    )
    aimAtOuter(true)
    const right = (type: string, buttons: number) =>
      runWithActiveRpcCaller(stalledInput === 'local-cli' ? { kind: 'local-cli' } : undefined, () =>
        mouse(type, 'right', buttons)
      )
    await right('mousePressed', 2)
    stallInner()
    vi.useFakeTimers()
    try {
      host.abort()
      await vi.runAllTimersAsync()
      await cleanup.promise
    } finally {
      vi.useRealTimers()
    }
    expect(agent.buttons).toBe(0)
    // A new hit test here would go back to the inner frame rather than finish the drag.
    aimAtOuter(false)
    await right('mouseReleased', 0)
    expect(
      calls
        .filter((c) => c.params.type === 'mouseReleased')
        .map((c) => [c.params.button, c.sessionId])
    ).toEqual([
      [
        'none',
        stalledInput === 'detached'
          ? 'new-inner'
          : stalledInput === 'explicit'
            ? 'client-sess'
            : 'inner-sess'
      ],
      ['right', 'outer-sess']
    ])
  }
)
