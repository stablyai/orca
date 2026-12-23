import { expect, it, vi } from 'vitest'
import { DesktopBrowserBridgeManager } from './desktop-browser-bridge-manager'

it('retires the recorded bridge attachment without closing a later one', async () => {
  const subscriptions: { closed: boolean }[] = []
  const manager = new DesktopBrowserBridgeManager({
    listCandidates: () => [
      { environmentId: 'environment-a', targetId: 'target-a', hostLabel: 'A' }
    ],
    supportsBridge: async () => true,
    subscribe: () => async () => {
      const subscription = { closed: false }
      subscriptions.push(subscription)
      return {
        requestId: 'attach',
        sendBinary: () => false,
        close: () => {
          subscription.closed = true
        }
      }
    },
    execute: async () => {
      throw new Error('unexpected browser request')
    },
    log: () => {}
  })
  try {
    manager.reconcile()
    await vi.waitFor(() => expect(subscriptions).toHaveLength(1))
    const retireOriginal = manager.captureRetirement('environment-a')
    expect(retireOriginal).toBeDefined()

    manager.resetEnvironment('environment-a')
    await vi.waitFor(() => expect(subscriptions).toHaveLength(2))
    retireOriginal?.()
    expect(subscriptions.map(({ closed }) => closed)).toEqual([true, false])

    const retireReplacement = manager.captureRetirement('environment-a')
    expect(retireReplacement).toBeDefined()
    retireReplacement?.()
    expect(subscriptions[1].closed).toBe(true)
  } finally {
    manager.dispose()
  }
})
