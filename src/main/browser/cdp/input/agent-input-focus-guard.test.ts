import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { enablePageFocusEmulation } from './agent-input-focus-guard'

function createFakeGuest(initiallyAttached = true): {
  guest: WebContents
  setAttached: (attached: boolean) => void
  detach: () => void
} {
  let attached = initiallyAttached
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: enablePageFocusEmulation reads only isDestroyed and debugger.
  const guest = {
    isDestroyed: () => false,
    debugger: dbg
  } as unknown as WebContents
  return {
    guest,
    setAttached: (next) => {
      attached = next
    },
    detach: () => {
      attached = false
      dbg.emit('detach', {}, 'target closed')
    }
  }
}

describe('enablePageFocusEmulation cache invariants', () => {
  it('re-enables focus emulation whenever the debugger detaches before or during caching', async () => {
    const { guest, setAttached, detach } = createFakeGuest(true)
    let sendCalls = 0

    await enablePageFocusEmulation(async () => {
      sendCalls++
      detach()
    }, guest)
    expect(sendCalls).toBe(1)

    setAttached(true)
    await enablePageFocusEmulation(async () => {
      sendCalls++
    }, guest)
    expect(sendCalls).toBe(2)

    await enablePageFocusEmulation(async () => {
      sendCalls++
    }, guest)
    expect(sendCalls).toBe(2)

    detach()
    setAttached(true)
    await enablePageFocusEmulation(async () => {
      sendCalls++
      detach()
      setAttached(true)
    }, guest)
    expect(sendCalls).toBe(3)

    await enablePageFocusEmulation(async () => {
      sendCalls++
    }, guest)
    expect(sendCalls).toBe(4)

    detach()
    setAttached(true)
    await enablePageFocusEmulation(async () => {
      sendCalls++
      setAttached(false)
    }, guest)
    expect(sendCalls).toBe(5)

    setAttached(true)
    await enablePageFocusEmulation(async () => {
      sendCalls++
    }, guest)
    expect(sendCalls).toBe(6)
  })
})
