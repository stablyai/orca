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
import { BRIDGE_CHAT_DISMISS_ZONE_GRANT } from '../protocol/bridge-frame-fields'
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

  it('suppresses unchanged echoes on ordinary init at N=30/300, republishes once on ready recovery, and stays silent without grant', async () => {
    const received: (BridgeChatDismissZone | null)[] = []
    const pair = createFakeBridgePortPair({ onChatDismissZone: (zone) => received.push(zone) })
    try {
      await pair.flush()
      expect(pair.client.getShellSession()?.grants.native).toContain(BRIDGE_CHAT_DISMISS_ZONE_GRANT)
      expect(received).toEqual([null])

      pair.client.publishChatDismissZone({ composerTop: 410, composerHeight: 98 })
      pair.client.publishChatDismissZone({ composerTop: 410, composerHeight: 98 })
      await pair.flush()
      expect(received).toEqual([null, { composerTop: 410, composerHeight: 98 }])

      // N=30 and 10N=300 ordinary init updates (storage/safe-area/keyboard) emit 0 unchanged echoes.
      for (const n of [30, 300]) {
        const sentBefore = pair.toShell.length
        const receivedBefore = received.length
        for (let i = 0; i < n; i += 1) {
          if (i % 2 === 0) {
            pair.host.publishStorage()
          } else {
            pair.host.publishSafeAreaInsets({ top: 47, right: 0, bottom: 34 + (i % 2), left: 0 })
          }
        }
        await pair.flush()
        expect(pair.toShell.length - sentBefore).toBe(0)
        expect(received.length - receivedBefore).toBe(0)
      }

      // Explicit ready/handshake recovery (stale state -> restart) resets host to null and republishes ONCE.
      const stateFrame = (generation: number) =>
        JSON.stringify({
          v: 1,
          type: 'state',
          connection: {
            state: 'connected',
            reconnectAttempt: 0,
            lastConnectedAt: null,
            lastInboundAt: null,
            generation
          }
        })
      pair.deliverToPage(stateFrame(2))
      const beforeRecovery = received.length
      pair.deliverToPage(stateFrame(1))
      await pair.flush()
      expect(received.slice(beforeRecovery)).toEqual([
        null,
        { composerTop: 410, composerHeight: 98 }
      ])

      // Explicit clear and close both reset host state to null.
      pair.client.publishChatDismissZone(null)
      await pair.flush()
      expect(received.at(-1)).toBeNull()

      pair.client.publishChatDismissZone({ composerTop: 380, composerHeight: 128 })
      await pair.flush()
      expect(received.at(-1)).toEqual({ composerTop: 380, composerHeight: 128 })

      pair.client.close()
      await pair.flush()
      expect(received.at(-1)).toBeNull()
    } finally {
      await disposeBridgePortPair(pair)
    }

    // Android / ungranted shell (no onChatDismissZone consumer): grant omitted, 0 frames at N=30/300.
    const ungrantedPair = createFakeBridgePortPair()
    try {
      await ungrantedPair.flush()
      expect(ungrantedPair.client.getShellSession()?.grants.native).not.toContain(
        BRIDGE_CHAT_DISMISS_ZONE_GRANT
      )
      for (const n of [30, 300]) {
        const sentBefore = ungrantedPair.toShell.length
        for (let i = 1; i <= n; i += 1) {
          ungrantedPair.client.publishChatDismissZone({
            composerTop: 400 + (i % 50),
            composerHeight: 80
          })
        }
        await ungrantedPair.flush()
        expect(ungrantedPair.toShell.length - sentBefore).toBe(0)
      }
    } finally {
      await disposeBridgePortPair(ungrantedPair)
    }
  })
})
