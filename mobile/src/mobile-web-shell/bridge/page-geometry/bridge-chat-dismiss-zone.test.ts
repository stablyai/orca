import { afterEach, describe, expect, it } from 'vitest'
import {
  BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
  measureChatDismissZone,
  normalizeChatDismissZone,
  publishChatDismissZonePublisher,
  reportChatDismissZone,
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
  it('rounds to half-pixel increments and clamps height to the viewport', () => {
    expect(normalizeChatDismissZone({ composerTop: 412.24, composerHeight: 98.74 }, 844)).toEqual({
      composerTop: 412,
      composerHeight: 98.5
    })
    expect(normalizeChatDismissZone({ composerTop: 780, composerHeight: 120 }, 844)).toEqual({
      composerTop: 780,
      composerHeight: 64
    })
  })

  it('rejects non-finite, zero, negative, and off-screen coordinates', () => {
    expect(normalizeChatDismissZone(null, 844)).toBeNull()
    expect(normalizeChatDismissZone({ composerTop: 0, composerHeight: 80 }, 844)).toBeNull()
    expect(normalizeChatDismissZone({ composerTop: -10, composerHeight: 80 }, 844)).toBeNull()
    expect(normalizeChatDismissZone({ composerTop: 400, composerHeight: 0 }, 844)).toBeNull()
    expect(normalizeChatDismissZone({ composerTop: 844, composerHeight: 80 }, 844)).toBeNull()
    expect(
      normalizeChatDismissZone({ composerTop: Number.NaN, composerHeight: 80 }, 844)
    ).toBeNull()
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
    // Owner A cleaning up after Owner B became active must not clear Owner B's zone.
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

describe('chatDismissZone bridge contract', () => {
  it('validates bounds on the envelope and refuses invalid frames', () => {
    expect(
      readBridgeClientMessage(
        JSON.stringify({
          v: 1,
          type: 'notify',
          name: BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
          zone: { composerTop: 410, composerHeight: 98 }
        })
      ).ok
    ).toBe(true)

    expect(
      readBridgeClientMessage(
        JSON.stringify({
          v: 1,
          type: 'notify',
          name: BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
          zone: null
        })
      ).ok
    ).toBe(true)

    for (const badZone of [
      { composerTop: 0, composerHeight: 98 },
      { composerTop: -5, composerHeight: 98 },
      { composerTop: 410, composerHeight: 0 },
      { composerTop: 5000, composerHeight: 98 }
    ]) {
      expect(
        readBridgeClientMessage(
          JSON.stringify({
            v: 1,
            type: 'notify',
            name: BRIDGE_CHAT_DISMISS_ZONE_NOTIFY,
            zone: badZone
          })
        ).ok
      ).toBe(false)
    }
  })

  it('publishes changes, clears on ready/close, reasserts on repeated init, and stays silent without the grant', async () => {
    const received: (BridgeChatDismissZone | null)[] = []
    const pair = createFakeBridgePortPair({
      onChatDismissZone: (zone) => received.push(zone)
    })
    try {
      await pair.flush()
      expect(pair.client.getShellSession()?.grants.native).toContain(BRIDGE_CHAT_DISMISS_ZONE_GRANT)
      expect(received).toEqual([null])

      pair.client.publishChatDismissZone({ composerTop: 410, composerHeight: 98 })
      pair.client.publishChatDismissZone({ composerTop: 410, composerHeight: 98 })
      await pair.flush()
      expect(received).toEqual([null, { composerTop: 410, composerHeight: 98 }])

      // Repeated init (e.g. safe-area update) reasserts the held zone.
      pair.host.publishKeyboardInset(336)
      await pair.flush()
      expect(received).toEqual([
        null,
        { composerTop: 410, composerHeight: 98 },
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

    // Older shell without chatDismissZone grant: client must post no chatDismissZone notify frame.
    const olderReceived: (BridgeChatDismissZone | null)[] = []
    const olderPair = createFakeBridgePortPair({
      onChatDismissZone: (zone) => olderReceived.push(zone),
      rewriteToPage: (json) => {
        const parsed: unknown = JSON.parse(json)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          Reflect.get(parsed, 'type') === 'init'
        ) {
          const grants: unknown = Reflect.get(parsed, 'grants')
          if (typeof grants === 'object' && grants !== null) {
            const native: unknown = Reflect.get(grants, 'native')
            if (Array.isArray(native)) {
              Reflect.set(
                grants,
                'native',
                native.filter((g) => g !== BRIDGE_CHAT_DISMISS_ZONE_GRANT)
              )
              return JSON.stringify(parsed)
            }
          }
        }
        return json
      }
    })
    try {
      await olderPair.flush()
      const sentBefore = olderPair.toShell.length
      olderPair.client.publishChatDismissZone({ composerTop: 410, composerHeight: 98 })
      await olderPair.flush()
      expect(olderPair.toShell.length).toBe(sentBefore)
      expect(olderReceived).toEqual([null])
    } finally {
      await disposeBridgePortPair(olderPair)
    }
  })
})
