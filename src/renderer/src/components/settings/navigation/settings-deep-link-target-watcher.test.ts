import { expect, it } from 'vitest'
import {
  createSettleNotifier,
  watchForSettingsDeepLinkTarget
} from './settings-deep-link-target-watcher'

const flushMicrotasks = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

// Focus settlement re-reads ownership in its settle listener, so it must run after the outcome code.
it('runs settle listeners once, after the code that settled, including late subscribers', async () => {
  const notifier = createSettleNotifier()
  const order: string[] = []
  notifier.whenSettled(() => order.push('early'))
  notifier.markSettled()
  notifier.notify()
  order.push('outcome code')
  notifier.notify()
  notifier.whenSettled(() => order.push('late'))
  await flushMicrotasks()
  expect(order).toEqual(['outcome code', 'early', 'late'])
})

it('reports one unavailable outcome when nothing can observe the target, unless cancelled first', async () => {
  let outcomes = 0
  const watch = watchForSettingsDeepLinkTarget({
    root: null,
    isTargetPresent: () => false,
    onTargetPresent: () => {},
    onTimeout: () => {
      outcomes += 1
    }
  })
  expect(watch.isActive()).toBe(false)
  await flushMicrotasks()
  expect(outcomes).toBe(1)

  let cancelledOutcomes = 0
  const cancelled = watchForSettingsDeepLinkTarget({
    root: null,
    isTargetPresent: () => false,
    onTargetPresent: () => {},
    onTimeout: () => {
      cancelledOutcomes += 1
    }
  })
  cancelled.cancel()
  await flushMicrotasks()
  expect(cancelledOutcomes).toBe(0)
})
