import { expect, it, vi } from 'vitest'
import { createLaunchedAgentWriteGuard } from './launched-agent-write-guard'

it('keeps output parser carry across fresh GJC foreground probes on the same PTY', async () => {
  const identity = { incarnationId: 'inc-1' }
  let onData: ((data: string) => void) | undefined
  const read = vi.fn(
    async (_ptyId: string, _agent: string, exact?: { launchIdentity?: string }) => {
      if (exact) {
        exact.launchIdentity = 'launch-1'
      }
      if (read.mock.calls.length === 2) {
        // The rest of the shell-return marker arrives during the Enter probe's foreground read.
        onData?.('04')
      }
      return 'agent'
    }
  )
  const runtime = {
    parts: {
      agents: {
        launchedAgentTerminalIdentity: () => identity,
        readLaunchedAgentForeground: read,
        launchedAgentHostProvesAgent: () => true,
        launchedAgentHostProvesShellAlone: () => false
      },
      output: {
        subscribeToTerminalData: (_ptyId: string, callback: (data: string) => void) => {
          onData = callback
          return () => {
            onData = undefined
          }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only the fields the write guard reads.
  const guard = createLaunchedAgentWriteGuard(runtime as never, 'gajae-code', {
    freshGjc: true
  })
  try {
    await guard.beforeWrite('pty-1')
    // The first half of the shell-return marker arrived during/after the paste.
    onData?.('\x1b[?20')
    await expect(guard.beforeWrite('pty-1')).rejects.toThrow('agent_not_in_foreground')
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    guard.dispose()
  }
})
