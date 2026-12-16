import { describe, expect, it, vi } from 'vitest'

const stopRuntime = vi.fn()
const setTrigger = vi.fn()
const beginQuit = vi.fn()
const detachesSettled = vi.fn()

vi.mock('../../runtime/agent-session/installation/structured-agent-session-runtime', () => ({
  stopStructuredAgentSessionRuntime: stopRuntime
}))
vi.mock(
  '../../runtime/agent-session/installation/structured-agent-session-runtime-teardown',
  () => ({
    setStructuredAgentSessionTeardownTrigger: setTrigger
  })
)
vi.mock('../../provider-relay/app-provider-relays', () => ({
  beginProviderRelayQuit: beginQuit,
  providerRelayDetachesSettled: detachesSettled
}))

import { stopOrcadStructuredAgentSessions } from './orcad-lifecycle'

describe('stopOrcadStructuredAgentSessions', () => {
  it('begins relay quit before stopping the runtime and drains detaches even if runtime shutdown throws', async () => {
    const order: string[] = []
    setTrigger.mockImplementation((trigger: string) => order.push(`trigger:${trigger}`))
    beginQuit.mockImplementation(() => order.push('beginQuit'))
    const shutdownDeferred = Promise.withResolvers<void>()
    stopRuntime.mockImplementation(() => {
      order.push('stopRuntime')
      return shutdownDeferred.promise
    })
    const detachDeferred = Promise.withResolvers<void>()
    detachesSettled.mockImplementation(() => {
      order.push('detachesSettled:start')
      return detachDeferred.promise.then(() => {
        order.push('detachesSettled:done')
      })
    })

    const run = stopOrcadStructuredAgentSessions()
    await vi.waitFor(() => expect(order).toContain('detachesSettled:start'))
    expect(order).toEqual(['trigger:quit', 'beginQuit', 'stopRuntime', 'detachesSettled:start'])

    // Even when runtime shutdown fails, detaches still drain before stopOrcadDaemon disconnects.
    shutdownDeferred.reject(new Error('journal flush failed'))
    await Promise.resolve()
    expect(order).not.toContain('detachesSettled:done')

    detachDeferred.resolve()
    await expect(run).rejects.toThrow('journal flush failed')
    expect(order).toEqual([
      'trigger:quit',
      'beginQuit',
      'stopRuntime',
      'detachesSettled:start',
      'detachesSettled:done'
    ])
  })
})
