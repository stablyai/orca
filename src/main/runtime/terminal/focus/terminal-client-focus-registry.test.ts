import { describe, expect, it } from 'vitest'
import type { TerminalClientFocusRequestEvent } from '../../../../shared/terminal/client-focus/terminal-client-focus-protocol'
import {
  TerminalClientFocusRegistry,
  type TerminalClientFocusRuntime
} from './terminal-client-focus-registry'

const runtime: TerminalClientFocusRuntime = {
  getRuntimeId: () => 'rt-headless'
}

const TARGET = {
  handle: 'term_story_a',
  worktreeId: 'wt-1',
  tabId: 'tab-1',
  leafId: 'leaf-1'
}

describe('TerminalClientFocusRegistry', () => {
  it('routes focus to a paired client by deviceId or case-insensitive name and ignores spoofed answers', async () => {
    const registry = new TerminalClientFocusRegistry({ timeoutMs: 2_000 })
    const received: TerminalClientFocusRequestEvent[] = []
    registry.register({
      pairedDeviceId: 'phone-1',
      pairedDeviceName: 'iPhone 16 Pro',
      clientKind: 'mobile',
      emit: (event) => received.push(event)
    })

    const pending = registry.requestFocus(runtime, 'iphone 16 pro', TARGET)
    expect(received).toHaveLength(1)
    const { requestId } = received[0]!

    // Another paired device cannot settle this device's focus request.
    expect(registry.settle({ pairedDeviceId: 'phone-2' }, { requestId, navigated: true })).toBe(
      false
    )
    expect(registry.settle({ pairedDeviceId: 'phone-1' }, { requestId, navigated: true })).toBe(
      true
    )

    await expect(pending).resolves.toEqual({ navigated: true, client: 'iPhone 16 Pro' })
  })

  it('settles pending requests as unconfirmed when the target client disconnects', async () => {
    const registry = new TerminalClientFocusRegistry({ timeoutMs: 5_000 })
    const unregister = registry.register({
      pairedDeviceId: 'mac-1',
      pairedDeviceName: 'MacBook Pro',
      clientKind: 'runtime',
      emit: () => {}
    })

    const pending = registry.requestFocus(runtime, 'mac-1', TARGET)
    unregister()

    await expect(pending).resolves.toEqual({ navigated: false, client: 'MacBook Pro' })
  })

  it('rejects offline and ambiguous client selectors', async () => {
    const registry = new TerminalClientFocusRegistry({ timeoutMs: 50 })
    await expect(registry.requestFocus(runtime, 'missing-phone', TARGET)).rejects.toMatchObject({
      code: 'remote_runtime_unavailable'
    })

    registry.register({
      pairedDeviceId: 'dev-1',
      pairedDeviceName: 'Work Laptop',
      clientKind: 'runtime',
      emit: () => {}
    })
    registry.register({
      pairedDeviceId: 'dev-2',
      pairedDeviceName: 'work laptop',
      clientKind: 'runtime',
      emit: () => {}
    })

    await expect(registry.requestFocus(runtime, 'Work Laptop', TARGET)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })

  it('waits for another stream when one of two streams on a device answers false first', async () => {
    const registry = new TerminalClientFocusRegistry({ timeoutMs: 2_000 })
    const firstEvents: TerminalClientFocusRequestEvent[] = []
    const secondEvents: TerminalClientFocusRequestEvent[] = []
    registry.register({
      pairedDeviceId: 'mac-1',
      pairedDeviceName: 'Studio Mac',
      clientKind: 'runtime',
      emit: (event) => firstEvents.push(event)
    })
    registry.register({
      pairedDeviceId: 'mac-1',
      pairedDeviceName: 'Studio Mac',
      clientKind: 'runtime',
      emit: (event) => secondEvents.push(event)
    })

    const pending = registry.requestFocus(runtime, 'mac-1', TARGET)
    expect(firstEvents).toHaveLength(1)
    expect(secondEvents).toHaveLength(1)
    const { requestId } = firstEvents[0]!
    expect(secondEvents[0]!.requestId).toBe(requestId)

    expect(registry.settle({ pairedDeviceId: 'mac-1' }, { requestId, navigated: false })).toBe(true)
    expect(registry.settle({ pairedDeviceId: 'mac-1' }, { requestId, navigated: true })).toBe(true)

    await expect(pending).resolves.toEqual({ navigated: true, client: 'Studio Mac' })

    const allFalsePending = registry.requestFocus(runtime, 'mac-1', TARGET)
    const secondRequestId = firstEvents[1]!.requestId
    expect(
      registry.settle({ pairedDeviceId: 'mac-1' }, { requestId: secondRequestId, navigated: false })
    ).toBe(true)
    expect(
      registry.settle({ pairedDeviceId: 'mac-1' }, { requestId: secondRequestId, navigated: false })
    ).toBe(true)
    await expect(allFalsePending).resolves.toEqual({ navigated: false, client: 'Studio Mac' })
  })
})
