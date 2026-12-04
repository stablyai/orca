import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { waitForGuestFirstPaint } from './guest-first-paint'

function createFakeEmbeddedGuest(): { guest: WebContents; emitter: EventEmitter } {
  const emitter = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: waitForGuestFirstPaint reads only EventEmitter, getType, and isOffscreen.
  const guest = Object.assign(emitter, {
    getType: () => 'webview',
    isOffscreen: () => false
  }) as unknown as WebContents
  return { guest, emitter }
}

describe('waitForGuestFirstPaint cache invariants', () => {
  it('skips redundant probes once painted and re-gates after did-navigate or failed probes', async () => {
    const { guest, emitter } = createFakeEmbeddedGuest()
    let holds = 0
    const holdPaint = (): (() => void) => {
      holds++
      return () => {}
    }

    // 1. A failed probe must not cache painted; the next call must re-probe and hold paint.
    let probeCalls = 0
    await waitForGuestFirstPaint(
      guest,
      async () => {
        probeCalls++
        return null
      },
      holdPaint
    )
    expect(probeCalls).toBe(1)
    expect(holds).toBe(0)

    await waitForGuestFirstPaint(
      guest,
      async (_method, params) => {
        probeCalls++
        if (params?.awaitPromise) {
          return { result: { value: undefined } }
        }
        return { result: { value: [false, 1001] } }
      },
      holdPaint
    )
    expect(probeCalls).toBe(3)
    expect(holds).toBe(1)

    // 2. Subsequent inputs on the painted document skip Runtime.evaluate.
    await waitForGuestFirstPaint(
      guest,
      async () => {
        probeCalls++
        return { result: { value: [true, 1001] } }
      },
      holdPaint
    )
    expect(probeCalls).toBe(3)

    // 3. A main-frame commit during an in-flight probe must not mark the new document painted.
    emitter.emit('did-navigate')
    await waitForGuestFirstPaint(
      guest,
      async () => {
        probeCalls++
        emitter.emit('did-navigate')
        return { result: { value: [true, 1001] } }
      },
      holdPaint
    )
    expect(probeCalls).toBe(4)

    await waitForGuestFirstPaint(
      guest,
      async (_method, params) => {
        probeCalls++
        if (params?.awaitPromise) {
          return { result: { value: undefined } }
        }
        return { result: { value: [false, 2002] } }
      },
      holdPaint
    )
    expect(probeCalls).toBe(6)
    expect(holds).toBe(2)
  })
})
