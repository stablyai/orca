import { describe, expect, it } from 'vitest'
import { HostAccountSignInFlows } from './host-account-sign-in-flows'

describe('HostAccountSignInFlows', () => {
  it('keeps an emoji whole when a long login failure is capped', async () => {
    const flows = new HostAccountSignInFlows(async () => {
      throw new Error(`${'a'.repeat(599)}😀tail`)
    }, 'linux')
    const started = flows.start('owner', 'claude')
    const status = await flows.wait('owner', started.flowId, started.revision)
    expect(status.phase).toBe('failed')
    expect(status.error).toBe(`${'a'.repeat(599)}…`)
  })

  it('keeps System default (null) distinct from saved account IDs and explains Windows rejection', async () => {
    const received: (string | null | undefined)[] = []
    const gate = Promise.withResolvers<void>()
    const flows = new HostAccountSignInFlows(async (_provider, _channel, accountId) => {
      received.push(accountId)
      await gate.promise
      return {}
    }, 'linux')
    const systemFlow = flows.start('owner', 'claude', null)
    // Repeating System default reuses the active flow; a saved account named 'system:' must not collide.
    expect(flows.start('owner', 'claude', null).flowId).toBe(systemFlow.flowId)
    expect(() => flows.start('owner', 'claude', 'system:')).toThrow(
      'Another account sign-in is already running on this host.'
    )
    gate.resolve()
    await flows.wait('owner', systemFlow.flowId, systemFlow.revision)
    const savedFlow = flows.start('owner', 'claude', 'system:')
    expect(savedFlow.flowId).not.toBe(systemFlow.flowId)
    await flows.wait('owner', savedFlow.flowId, savedFlow.revision)
    expect(received).toEqual([null, 'system:'])

    const windowsFlows = new HostAccountSignInFlows(async () => ({}), 'win32')
    expect(() => windowsFlows.start('owner', 'claude', null)).toThrow(
      'Signing in again from another device is not available on Windows hosts yet.'
    )
  })
})
