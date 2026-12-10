import { afterEach, expect, it, vi } from 'vitest'
import { useRunningTerminalCloseConfirmStore as store } from './running-terminal-close-confirm'

afterEach(async () => {
  if (vi.isFakeTimers()) {
    await vi.advanceTimersByTimeAsync(350)
  }
  store.getState().confirmAllRunningTerminalCloses()
  vi.useRealTimers()
})

it('keeps an eligible queued offer through a duplicate close and preserves both decisions', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  const offer = Promise.withResolvers<boolean>()
  const decisions: string[] = []
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'first',
    copyKind: 'agent',
    onConfirm: () => {}
  })
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'second',
    copyKind: 'agent',
    canSleepInstead: true,
    checkSleepOffer: () => offer.promise,
    onConfirm: () => decisions.push('original')
  })
  store.getState().dismissRunningTerminalClose()
  const pending = store.getState().runningTerminalCloseConfirm!
  expect(pending.canSleepInstead).toBe(false)
  expect(pending.sleepOfferCheck).toBeDefined()
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'second',
    copyKind: 'agent',
    onConfirm: () => decisions.push('duplicate')
  })
  offer.resolve(true)
  await vi.advanceTimersByTimeAsync(350)
  expect(store.getState().runningTerminalCloseConfirm).toMatchObject({
    requestId: pending.requestId,
    canSleepInstead: true,
    sleepOfferCheck: undefined
  })
  store.getState().confirmRunningTerminalClose()
  expect(decisions).toEqual(['original', 'duplicate'])
})

it('cannot add Sleep to an ineligible queued request', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  for (const terminalTabId of ['first', 'second']) {
    store.getState().requestRunningTerminalCloseConfirm({
      terminalTabId,
      copyKind: 'agent',
      canSleepInstead: false,
      checkSleepOffer: async () => true,
      onConfirm: () => {}
    })
  }
  store.getState().dismissRunningTerminalClose()
  await vi.advanceTimersByTimeAsync(350)
  expect(store.getState().runningTerminalCloseConfirm).toMatchObject({
    terminalTabId: 'second',
    canSleepInstead: false
  })
  expect(store.getState().runningTerminalCloseConfirm?.sleepOfferCheck).toBeUndefined()
})

it('rechecks an initially hidden offer before making it actionable', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  const offer = Promise.withResolvers<boolean>()
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'behind-pinned',
    copyKind: 'agent',
    canSleepInstead: true,
    checkSleepOffer: () => offer.promise,
    onConfirm: () => {}
  })
  store.getState().recheckRunningTerminalCloseSleepOffer()
  expect(store.getState().runningTerminalCloseConfirm?.canSleepInstead).toBe(false)
  expect(store.getState().runningTerminalCloseConfirm?.sleepOfferCheck).toBeDefined()
  offer.resolve(false)
  await vi.advanceTimersByTimeAsync(350)
  expect(store.getState().runningTerminalCloseConfirm?.canSleepInstead).toBe(false)
  expect(store.getState().runningTerminalCloseConfirm?.sleepOfferCheck).toBeUndefined()
})

it('rechecks a queued agent close after another terminal becomes busy', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  let thirdTerminalBusy = false
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'first',
    copyKind: 'agent',
    onConfirm: () => {}
  })
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'second',
    copyKind: 'agent',
    canSleepInstead: true,
    checkSleepOffer: async () => !thirdTerminalBusy,
    onConfirm: () => {}
  })
  thirdTerminalBusy = true
  store.getState().dismissRunningTerminalClose()
  await vi.advanceTimersByTimeAsync(350)
  expect(store.getState().runningTerminalCloseConfirm).toMatchObject({
    terminalTabId: 'second',
    canSleepInstead: false
  })
})

it('does not apply a late offer check to the next queued close', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  const oldCheck = Promise.withResolvers<boolean>()
  for (const terminalTabId of ['first', 'second', 'third']) {
    store.getState().requestRunningTerminalCloseConfirm({
      terminalTabId,
      copyKind: 'agent',
      onConfirm: () => {},
      ...(terminalTabId === 'second'
        ? { canSleepInstead: true, checkSleepOffer: () => oldCheck.promise }
        : {})
    })
  }
  store.getState().dismissRunningTerminalClose()
  await vi.advanceTimersByTimeAsync(350)
  expect(store.getState().runningTerminalCloseConfirm?.canSleepInstead).toBe(false)
  store.getState().dismissRunningTerminalClose()
  oldCheck.resolve(true)
  await vi.advanceTimersByTimeAsync(350)
  expect(store.getState().runningTerminalCloseConfirm).toMatchObject({ terminalTabId: 'third' })
  expect(store.getState().runningTerminalCloseConfirm?.canSleepInstead).toBeUndefined()
})
