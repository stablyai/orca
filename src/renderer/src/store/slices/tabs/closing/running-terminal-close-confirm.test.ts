import { afterEach, expect, it, vi } from 'vitest'
import { useRunningTerminalCloseConfirmStore as store } from './running-terminal-close-confirm'

afterEach(() => {
  store.getState().confirmAllRunningTerminalCloses()
  vi.useRealTimers()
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
