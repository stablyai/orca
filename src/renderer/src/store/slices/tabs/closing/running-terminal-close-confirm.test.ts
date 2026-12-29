import { afterEach, expect, it, vi } from 'vitest'
import { useRunningTerminalCloseConfirmStore as store } from './running-terminal-close-confirm'

afterEach(async () => {
  if (vi.isFakeTimers()) {
    await vi.advanceTimersByTimeAsync(350)
  }
  store.getState().confirmAllRunningTerminalCloses()
  vi.useRealTimers()
})

it('keeps a queued close through a duplicate close and preserves both decisions', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  const decisions: string[] = []
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'first',
    copyKind: 'agent',
    onConfirm: () => {}
  })
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'second',
    copyKind: 'agent',
    onConfirm: () => decisions.push('original')
  })
  store.getState().dismissRunningTerminalClose()
  const pending = store.getState().runningTerminalCloseConfirm!
  store.getState().requestRunningTerminalCloseConfirm({
    terminalTabId: 'second',
    copyKind: 'agent',
    onConfirm: () => decisions.push('duplicate')
  })
  await vi.advanceTimersByTimeAsync(350)
  expect(store.getState().runningTerminalCloseConfirm?.requestId).toBe(pending.requestId)
  store.getState().confirmRunningTerminalClose()
  expect(decisions).toEqual(['original', 'duplicate'])
})

it('keeps a queued worker waiting when ordinary tabs are stopped together', async () => {
  vi.useFakeTimers()
  const stopped: string[] = []
  for (const id of ['shell', 'worker', 'build']) {
    store.getState().requestRunningTerminalCloseConfirm({
      terminalTabId: id,
      copyKind: id === 'worker' ? 'worker' : 'command',
      onConfirm: () => stopped.push(id)
    })
  }
  store.getState().confirmAllRunningTerminalCloses()
  expect(stopped).toEqual(['shell', 'build'])
  expect(store.getState().runningTerminalCloseConfirm?.terminalTabId).toBe('worker')
  await vi.advanceTimersByTimeAsync(350)
  store.getState().confirmRunningTerminalClose()
  expect(stopped).toEqual(['shell', 'build', 'worker'])
})
