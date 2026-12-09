import { expect, it, vi } from 'vitest'
import {
  recordTerminalLaunchMetadata,
  resolveTerminalLaunchResult
} from '../launch/terminal-launch-result'
import { observeTerminalCommandPaint } from '../input/terminal-command-paint-record'
import { TerminalLineRing } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { RuntimeTerminalIdlePolls } from './terminal-idle-polls'
import { RuntimeTerminalWait } from './terminal-wait'
import { RuntimeTerminalWaiterRegistry } from './terminal-waiter-registry'

it('does not settle a fresh explicit command on quiet foreground before it prints', async () => {
  vi.useFakeTimers()
  const waiters = new RuntimeTerminalWaiterRegistry()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fresh connected pane has no reports, title, paint or owner bindings.
  const pty = {
    ptyId: 'fresh-command',
    connected: true,
    incarnationId: null,
    lastExitCode: null,
    lastAgentStatus: null,
    lastOscTitle: null,
    lastOutputAt: null,
    tailBuffer: new TerminalLineRing(),
    tailPartialLine: '',
    tailPreview: ''
  } as RuntimePtyWorktreeRecord
  const spawned = { id: pty.ptyId }
  recordTerminalLaunchMetadata(pty, spawned, resolveTerminalLaunchResult(spawned, {}), 'test-app')
  const source = {
    quiescenceMs: 10,
    getPaneAgent: () => null,
    getAdoptedPtyIdleStatus: () => null,
    getFirstPartyAgentStatus: () => null,
    readScreenLines: () => null
  }
  const polls = new RuntimeTerminalIdlePolls({
    ...source,
    intervalMs: 10,
    getForegroundProcess: async () => 'test-app',
    // Markerless shells haven't supplied attributed paint information.
    hasCommandPainted: () => true,
    readVisibleScreen: () => null,
    resolve: (waiter, result) => waiters.resolve(waiter, result)
  })
  const wait = new RuntimeTerminalWait(
    {
      ...source,
      getTerminalPty: () => ({ pty }),
      exitUnsettled: () => false,
      startVisibleReadProbe: () => {}
    },
    waiters,
    polls
  )
  let settled: Awaited<ReturnType<RuntimeTerminalWait['wait']>> | undefined
  const result = wait.wait('fixture', { condition: 'tui-idle', timeoutMs: 1000 }).then((value) => {
    settled = value
  })
  try {
    await vi.advanceTimersByTimeAsync(100)
    expect(settled).toBeUndefined()
    pty.lastOutputAt = Date.now()
    observeTerminalCommandPaint(pty, '\x07', '\x07', pty.lastOutputAt)
    await vi.advanceTimersByTimeAsync(100)
    expect(settled).toBeUndefined()
    pty.lastOutputAt = Date.now()
    observeTerminalCommandPaint(pty, 'Ready', 'Ready', pty.lastOutputAt)
    await vi.advanceTimersByTimeAsync(100)
    expect(settled).toMatchObject({ satisfied: true })
    await result
  } finally {
    // Drive/clean any remaining poll/timeout on an assertion failure.
    waiters.rejectPty(pty.ptyId, 'fixture-stop')
    await result.catch(() => {})
    vi.useRealTimers()
  }
})
