import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
  finishInteractiveKeyboardDrag,
  freezeDuringInteractiveKeyboardDrag,
  isInteractiveKeyboardDragActive,
  measureChatDismissZone,
  normalizeChatDismissZone,
  publishChatDismissZonePublisher,
  reportChatDismissZone,
  syncSettledKeyboardInset,
  type BridgeChatDismissZone
} from './bridge-chat-dismiss-zone'
import { readBridgeClientMessage } from '../protocol/bridge-envelope'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../test-support/bridge-port-pair-test-harness'

afterEach(() => {
  publishChatDismissZonePublisher(null)
})

describe('normalizeChatDismissZone and measureChatDismissZone', () => {
  it('rounds to half-pixel increments, clamps to viewport, and rejects invalid/off-screen coordinates', () => {
    expect(normalizeChatDismissZone({ composerTop: 412.24, composerHeight: 98.74 }, 844)).toEqual({
      composerTop: 412,
      composerHeight: 98.5
    })
    expect(normalizeChatDismissZone({ composerTop: 780, composerHeight: 120 }, 844)).toEqual({
      composerTop: 780,
      composerHeight: 64
    })
    for (const bad of [
      null,
      { composerTop: 0, composerHeight: 80 },
      { composerTop: -10, composerHeight: 80 },
      { composerTop: 400, composerHeight: 0 },
      { composerTop: 844, composerHeight: 80 },
      { composerTop: Number.NaN, composerHeight: 80 }
    ]) {
      expect(normalizeChatDismissZone(bad, 844)).toBeNull()
    }
  })

  it('includes composerInset bottom margin, clips to lower-scroll bounds, and ignores hidden bars', () => {
    expect(
      measureChatDismissZone({
        barRect: { top: 410, bottom: 500, width: 361, height: 90 },
        insetRect: { top: 404, bottom: 508, width: 393, height: 104 },
        clipRect: { top: 200, bottom: 508, width: 393, height: 308 },
        viewportHeight: 844
      })
    ).toEqual({ composerTop: 410, composerHeight: 98 })
    expect(
      measureChatDismissZone({
        barRect: { top: 390, bottom: 490, width: 361, height: 100 },
        insetRect: { top: 384, bottom: 498, width: 393, height: 114 },
        clipRect: { top: 420, bottom: 508, width: 393, height: 88 },
        viewportHeight: 844
      })
    ).toEqual({ composerTop: 420, composerHeight: 78 })
    expect(
      measureChatDismissZone({
        barRect: { top: 520, bottom: 600, width: 361, height: 80 },
        clipRect: { top: 200, bottom: 508, width: 393, height: 308 },
        viewportHeight: 844
      })
    ).toBeNull()
    expect(
      measureChatDismissZone({
        barRect: { top: 410, bottom: 410, width: 0, height: 0 },
        viewportHeight: 844
      })
    ).toBeNull()
  })

  it('deduplicates unchanged zones and prevents an inactive owner cleanup from clearing an active owner', () => {
    const published: (BridgeChatDismissZone | null)[] = []
    publishChatDismissZonePublisher((zone) => published.push(zone))
    const ownerA = Symbol('a')
    const ownerB = Symbol('b')

    reportChatDismissZone(ownerA, { composerTop: 410, composerHeight: 98 })
    reportChatDismissZone(ownerA, { composerTop: 410, composerHeight: 98 })
    reportChatDismissZone(ownerB, { composerTop: 390, composerHeight: 118 })
    reportChatDismissZone(ownerA, null)
    reportChatDismissZone(ownerB, null)
    reportChatDismissZone(ownerB, null)

    expect(published).toEqual([
      { composerTop: 410, composerHeight: 98 },
      { composerTop: 390, composerHeight: 118 },
      null
    ])
  })
})

describe('interactive drag settlement', () => {
  it('thaws layout once, whether the matching inset arrives or never does', () => {
    vi.useFakeTimers()
    let layouts = 0
    const layout = freezeDuringInteractiveKeyboardDrag(() => (layouts += 1), true)
    const drag = (): void => {
      Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
      finishInteractiveKeyboardDrag(-1)
      layout.run()
    }
    try {
      publishChatDismissZonePublisher(() => {})
      syncSettledKeyboardInset(336)

      drag()
      finishInteractiveKeyboardDrag(0)
      expect([isInteractiveKeyboardDragActive(), layouts]).toEqual([true, 0])
      syncSettledKeyboardInset(0)
      vi.runAllTimers()
      expect([isInteractiveKeyboardDragActive(), layouts]).toEqual([false, 1])

      drag()
      finishInteractiveKeyboardDrag(200)
      syncSettledKeyboardInset(324)
      expect(isInteractiveKeyboardDragActive()).toBe(true)
      vi.runAllTimers()
      expect([isInteractiveKeyboardDragActive(), layouts]).toEqual([false, 2])

      // A drag that starts before the last one settled owns the freeze.
      drag()
      finishInteractiveKeyboardDrag(200)
      drag()
      vi.runAllTimers()
      expect(isInteractiveKeyboardDragActive()).toBe(true)
    } finally {
      finishInteractiveKeyboardDrag(null)
      layout.dispose()
      vi.useRealTimers()
    }
  })
})

describe('chatDismissZone bridge contract', () => {
  it('validates bounds on the envelope and refuses invalid frames', () => {
    for (const zone of [{ composerTop: 410, composerHeight: 98 }, null]) {
      expect(
        readBridgeClientMessage(
          JSON.stringify({ v: 1, type: 'notify', name: BRIDGE_CHAT_DISMISS_ZONE_NOTIFY, zone })
        ).ok
      ).toBe(true)
    }
    for (const zone of [
      { composerTop: 0, composerHeight: 98 },
      { composerTop: -5, composerHeight: 98 },
      { composerTop: 410, composerHeight: 0 },
      { composerTop: 5000, composerHeight: 98 }
    ]) {
      expect(
        readBridgeClientMessage(
          JSON.stringify({ v: 1, type: 'notify', name: BRIDGE_CHAT_DISMISS_ZONE_NOTIFY, zone })
        ).ok
      ).toBe(false)
    }
  })

  it('repeats its zone, clears included, on every init, so a lost notify cannot outlive one', async () => {
    const received: (BridgeChatDismissZone | null)[] = []
    const pair = createFakeBridgePortPair({ onChatDismissZone: (zone) => received.push(zone) })
    const zone = { composerTop: 410, composerHeight: 98 }
    const reinit = async () => {
      received.length = 0
      pair.host.publishSafeAreaInsets({ top: 47, right: 0, bottom: 34, left: next++ })
      await pair.flush()
      return received.at(-1)
    }
    let next = 1
    try {
      await pair.flush()
      pair.client.publishChatDismissZone(zone)
      expect(await reinit()).toEqual(zone)
      pair.client.publishChatDismissZone(null)
      await pair.flush()
      expect(await reinit()).toBeNull()
      pair.client.publishChatDismissZone(zone)
      pair.client.close()
      await pair.flush()
      expect(received.at(-1)).toBeNull()
    } finally {
      await disposeBridgePortPair(pair)
    }
  })

  it('sends nothing to a shell that did not grant it', async () => {
    const pair = createFakeBridgePortPair()
    try {
      await pair.flush()
      const sent = pair.toShell.length
      pair.client.publishChatDismissZone({ composerTop: 410, composerHeight: 98 })
      await pair.flush()
      expect(pair.toShell.length).toBe(sent)
    } finally {
      await disposeBridgePortPair(pair)
    }
  })
})
