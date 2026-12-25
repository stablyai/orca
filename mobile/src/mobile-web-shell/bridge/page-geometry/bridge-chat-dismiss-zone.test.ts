import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
  finishInteractiveKeyboardDrag,
  freezeDuringInteractiveKeyboardDrag,
  isInteractiveKeyboardDragActive,
  measureChatDismissZone,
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

const zoneAt = (startBottom: number): BridgeChatDismissZone => ({
  composerHeight: 98,
  startBottom,
  startLeft: 0,
  startRight: 390
})

describe('measureChatDismissZone', () => {
  const viewport = { width: 1024, height: 844 }
  const box = (top: number, bottom: number, left = 320, right = 1024) => ({
    top,
    bottom,
    left,
    right
  })

  it('starts drags only in the transcript: beside the sidebar and above queued cards', () => {
    expect(
      measureChatDismissZone({
        bar: box(410, 500, 336, 1008),
        inset: box(404, 508),
        lower: box(300, 508),
        chat: box(0, 844),
        viewport
      })
    ).toEqual({ composerHeight: 98, startBottom: 300, startLeft: 320, startRight: 1024 })
  })

  it('clips a composer scrolled partly out, and has no zone for one that is hidden', () => {
    const lower = box(420, 508)
    const measure = (bar: ReturnType<typeof box>) =>
      measureChatDismissZone({ bar, inset: null, lower, chat: null, viewport })
    expect(measure(box(390, 490))).toMatchObject({ composerHeight: 70, startBottom: 420 })
    expect(measure(box(520, 600))).toBeNull()
    expect(measure(box(430, 430, 0, 0))).toBeNull()
  })
})

describe('chat dismiss zone ownership', () => {
  it('deduplicates unchanged zones and prevents an inactive owner cleanup from clearing an active owner', () => {
    const published: (BridgeChatDismissZone | null)[] = []
    publishChatDismissZonePublisher((zone) => published.push(zone))
    const ownerA = Symbol('a')
    const ownerB = Symbol('b')

    reportChatDismissZone(ownerA, zoneAt(410))
    reportChatDismissZone(ownerA, zoneAt(410))
    reportChatDismissZone(ownerB, zoneAt(390))
    reportChatDismissZone(ownerA, null)
    reportChatDismissZone(ownerB, null)
    reportChatDismissZone(ownerB, null)

    expect(published).toEqual([zoneAt(410), zoneAt(390), null])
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
    for (const zone of [zoneAt(410), null]) {
      expect(
        readBridgeClientMessage(
          JSON.stringify({ v: 1, type: 'notify', name: BRIDGE_CHAT_DISMISS_ZONE_NOTIFY, zone })
        ).ok
      ).toBe(true)
    }
    for (const zone of [
      zoneAt(0),
      zoneAt(-5),
      zoneAt(5000),
      { ...zoneAt(410), composerHeight: 0 },
      { ...zoneAt(410), startRight: 0 }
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
    const zone = zoneAt(410)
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
      pair.client.publishChatDismissZone(zoneAt(410))
      await pair.flush()
      expect(pair.toShell.length).toBe(sent)
    } finally {
      await disposeBridgePortPair(pair)
    }
  })
})
