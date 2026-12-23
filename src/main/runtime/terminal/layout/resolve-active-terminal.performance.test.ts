import { expect, it, vi } from 'vitest'
import { setupTerminals, WORKTREE_ID } from './orca-runtime-layout-owner-start-fixture'

// #70308 projected every pane's agent status for each implicit terminal command.
// A call naming no worktree searches every workspace, so it must not project either.
it.for([
  ['the worktree', `id:${WORKTREE_ID}`],
  ['a call naming no worktree', undefined]
])(
  'resolves the shown terminal without reading provider status for %s',
  async ([, selector], { onTestFinished }) => {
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

    const handle = await runtime.resolveActiveTerminal(selector)

    expect(handle).toBe(terminals[1]!.handle)
    expect(getRows).toHaveBeenCalledTimes(0)
  }
)
