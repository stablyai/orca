import { afterEach, expect, it, vi } from 'vitest'
import { waitForWorktreeStartupFollowup } from './runtime-worktree-startup-readiness'

afterEach(() => {
  vi.useRealTimers()
})

it('holds the prompt when the foreground cannot be read, even with child processes', async () => {
  vi.useFakeTimers()
  const ready = waitForWorktreeStartupFollowup(
    {
      getPtyId: () => 'pty-1',
      getForegroundProcess: async () => null,
      hasChildProcesses: async () => true,
      subscribeToData: () => () => {},
      readRecentOutput: () => undefined,
      write: () => {}
    },
    'terminal-1',
    'claude'
  )
  await vi.runAllTimersAsync()

  expect(await ready).toBeNull()
})
