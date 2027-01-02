import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireElectronDebugger } from '../debugger/electron-debugger-lease'
import { trackBrowserGuestInputGesture } from '../../guest-lifecycle/input/browser-guest-input-gesture'
import { sendOffscreenPagePointerInput } from './offscreen-frame-pointer-route'

// #48525 STA-18087: a click on a Server page must not list every browser target for each press.

type Sent = { method: string; params: Record<string, unknown> }
type Hit = { nodeName: string; frameId?: string }
/** What the page's own hit test finds, and how long each page probe takes. */
type Page = { hit: Hit; probeMs?: number }

const CROSS_SITE_FRAME = { targetId: 'oopif', type: 'iframe', parentFrameId: 'main' }

/** A browser holding `otherTargets` unrelated pages and workers, plus the page's own frame if it hits one. */
function fakeBrowser(otherTargets: number, { hit, probeMs = 0 }: Page) {
  const sent: Sent[] = []
  const listed = { listings: 0, records: 0 }
  const targetInfos = [
    ...Array.from({ length: otherTargets }, (_, i) => ({
      targetId: `other-${i}`,
      type: i % 2 === 0 ? 'page' : 'service_worker'
    })),
    ...(hit.frameId === CROSS_SITE_FRAME.targetId ? [CROSS_SITE_FRAME] : [])
  ]
  const send = async (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> => {
    sent.push({ method, params })
    if (method.startsWith('DOM.') || method === 'Page.getLayoutMetrics') {
      // A busy renderer: the clock moves on while the probe runs, without firing its timeout.
      vi.setSystemTime(Date.now() + probeMs)
    }
    switch (method) {
      case 'Target.getTargets': {
        const types = Array.isArray(params.filter)
          ? new Set(params.filter.map((entry: { type?: string }) => entry.type))
          : null
        const listedInfos = targetInfos.filter((info) => !types || types.has(info.type))
        listed.listings += 1
        listed.records += listedInfos.length
        return { targetInfos: listedInfos }
      }
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main' } } }
      case 'Page.getLayoutMetrics':
        return { cssVisualViewport: { pageX: 0, pageY: 0 } }
      case 'DOM.getNodeForLocation':
        return { backendNodeId: 1 }
      case 'DOM.describeNode':
        // Inside the frame the pointer is over a button.
        return { node: sessionId ? { nodeName: 'BUTTON' } : hit }
      case 'DOM.getBoxModel': {
        const quad = [0, 0, 100, 0, 100, 100, 0, 100]
        return { model: { content: quad, border: quad, width: 100, height: 100 } }
      }
      default:
        return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only `id` and keys WeakMaps by the guest.
  const guest = { id: otherTargets } as unknown as WebContents
  return { sent, listed, send, guest }
}

describe('offscreen pointer routing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // #66197: 60Hz stationary wheel bursts over a cross-site frame reuse the cached route and skip per-tick flushes while a stream holds the debugger.
  it('bounds hit-tests and skips inline flush/focus-emulation across a 60Hz streamed wheel burst', async () => {
    const { sent, send } = fakeBrowser(100, {
      hit: { nodeName: 'IFRAME', frameId: CROSS_SITE_FRAME.targetId }
    })
    const wheelSessions: (string | undefined)[] = []
    const sendWithAttach = async (
      method: string,
      params: Record<string, unknown>,
      sessionId?: string
    ): Promise<unknown> => {
      if (method === 'Target.attachToTarget') {
        return { sessionId: 'frame-session' }
      }
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseWheel') {
        wheelSessions.push(sessionId)
      }
      return await send(method, params, sessionId)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route and lease only inspect these WebContents members.
    const guest = {
      id: 42_001,
      isDestroyed: () => false,
      isOffscreen: () => false,
      getURL: () => 'https://example.com/',
      mainFrame: {
        processId: 10,
        origin: 'https://example.com',
        framesInSubtree: [
          { processId: 10, origin: 'https://example.com', isDestroyed: () => false },
          { processId: 20, origin: 'https://embed.other.example', isDestroyed: () => false }
        ]
      },
      debugger: Object.assign(new EventEmitter(), {
        isAttached: () => true,
        attach: () => {},
        detach: () => {}
      })
    } as unknown as WebContents
    const streamLease = acquireElectronDebugger(guest, { screencast: true })
    const commandLease = acquireElectronDebugger(guest)
    try {
      for (let i = 0; i < 60; i += 1) {
        await sendOffscreenPagePointerInput(guest, sendWithAttach, {
          type: 'mouseWheel',
          x: 50,
          y: 50,
          deltaX: 0,
          deltaY: 40,
          buttons: 0
        })
        vi.advanceTimersByTime(16)
      }
    } finally {
      commandLease.release()
      streamLease.release()
    }
    const moves = sent.filter(
      (s) => s.method === 'Input.dispatchMouseEvent' && s.params.type === 'mouseMoved'
    )
    const nodeHits = sent.filter((s) => s.method === 'DOM.getNodeForLocation')
    const focusEmulations = sent.filter((s) => s.method === 'Emulation.setFocusEmulationEnabled')
    expect(wheelSessions).toHaveLength(60)
    expect(wheelSessions.every((sid) => sid === 'frame-session')).toBe(true)
    // The pointer entering the frame, not a flush per wheel.
    expect(moves).toHaveLength(1)
    expect(focusEmulations).toHaveLength(0)
    // 60 * 16ms = 960ms across 250ms cache windows -> at most 4 route resolutions (2 hits each: root + child).
    expect(nodeHits.length).toBeLessThanOrEqual(8)
  })
})

describe('offscreen pointer activation reporting', () => {
  type GuestSender = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ) => Promise<unknown>

  function createFrameRouteGuest(id: number): { guest: WebContents; send: GuestSender } {
    const emitter = new EventEmitter()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only these WebContents members.
    const guest = Object.assign(emitter, {
      id,
      session: {},
      debugger: new EventEmitter(),
      isDestroyed: () => false,
      isOffscreen: () => true,
      getURL: () => 'https://example.com/',
      mainFrame: {
        processId: 1,
        origin: 'https://example.com',
        framesInSubtree: [
          { processId: 1, origin: 'https://example.com', isDestroyed: () => false },
          { processId: 2, origin: 'https://accounts.example', isDestroyed: () => false }
        ]
      }
    }) as unknown as WebContents
    const send: GuestSender = async (method, _params, sessionId) => {
      switch (method) {
        case 'Target.getTargets':
          return { targetInfos: [{ targetId: 'oopif', type: 'iframe', parentFrameId: 'main' }] }
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'main' } } }
        case 'Page.getLayoutMetrics':
          return { cssVisualViewport: { pageX: 0, pageY: 0 } }
        case 'DOM.getNodeForLocation':
          return { backendNodeId: 1 }
        case 'DOM.describeNode':
          return {
            node: sessionId ? { nodeName: 'BUTTON' } : { nodeName: 'IFRAME', frameId: 'oopif' }
          }
        case 'DOM.getBoxModel': {
          const quad = [0, 0, 100, 0, 100, 100, 0, 100]
          return { model: { content: quad, border: quad, width: 100, height: 100 } }
        }
        case 'Target.attachToTarget':
          return { sessionId: 'frame-session' }
        default:
          return {}
      }
    }
    return { guest, send }
  }

  it('reports routed frame presses and releases as browser activation', async () => {
    const { guest, send } = createFrameRouteGuest(91_001)
    const activations: boolean[] = []
    const gesture = trackBrowserGuestInputGesture(guest, {
      onActivatingInput: (byAgent) => activations.push(byAgent),
      isAgentCommandShownHere: () => false
    })
    try {
      await sendOffscreenPagePointerInput(guest, send, {
        type: 'mousePressed',
        x: 50,
        y: 50,
        button: 'left',
        buttons: 1
      })
      expect(activations).toEqual([false])
      expect(gesture.consume()).toEqual({
        byAgent: false,
        fromThisDesktop: true,
        systemBrowserChord: false
      })

      await sendOffscreenPagePointerInput(guest, send, {
        type: 'mouseReleased',
        x: 50,
        y: 50,
        button: 'left',
        buttons: 0
      })
      expect(activations).toEqual([false, false])
      expect(gesture.consume()).not.toBeNull()
    } finally {
      gesture.dispose()
    }
  })
})
