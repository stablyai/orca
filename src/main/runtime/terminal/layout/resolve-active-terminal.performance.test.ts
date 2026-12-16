import { expect, it, vi } from 'vitest'
import { setupTerminals, WORKTREE_ID } from './orca-runtime-layout-owner-start-fixture'

// #70308 projected every pane's agent status for each implicit terminal command.
it('resolves the shown terminal without reading provider status for the worktree', async ({
  onTestFinished
}) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const getRows = vi.fn(() => [])
  const { runtime, terminals, showInWindow } = await setupTerminals(2, {
    getAgentProviderSessionRowsForPane: getRows
  })
  await showInWindow(terminals[1]!.tabId!)
  getRows.mockClear()

  const handle = await runtime.resolveActiveTerminal(`id:${WORKTREE_ID}`)

  expect(handle).toBe(terminals[1]!.handle)
  expect(getRows).toHaveBeenCalledTimes(0)
})
