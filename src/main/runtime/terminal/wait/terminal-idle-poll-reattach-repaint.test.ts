import { expect, it } from 'vitest'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { RuntimeTerminalIdlePolls } from './terminal-idle-polls'
import type { TerminalWaiter } from './terminal-waiter'

const ptyId = 'pty-reattached'

function waiter(): TerminalWaiter {
  return {
    handle: 'term-reattached',
    ptyId,
    condition: 'tui-idle',
    resolve: () => {},
    reject: () => {},
    timeout: null,
    cancelIdlePoll: null,
    abortCleanup: null
  }
}

it('asks a pending reattached pane to repaint before the idle sweep', () => {
  const requested: string[] = []
  const polls = new RuntimeTerminalIdlePolls({
    quiescenceMs: 3000,
    getAdoptedPtyIdleStatus: () => null,
    getPaneAgent: () => 'claude',
    getFirstPartyAgentStatus: () => null,
    readScreenLines: () => null,
    intervalMs: 2000,
    getForegroundProcess: () => null,
    hasCommandPainted: () => false,
    readVisibleScreen: () => null,
    resolve: () => {},
    requestReattachedRepaint: (id) => {
      requested.push(id)
    }
  })
  const pending = waiter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: start() reads only ptyId until the first tick, and this pending verdict has no recheckAt.
  const pty = { ptyId } as RuntimePtyWorktreeRecord
  polls.start(pending, pty, { kind: 'pending', quietForeground: 'closed' })
  try {
    expect(requested).toEqual([ptyId])
  } finally {
    pending.cancelIdlePoll?.()
  }
  expect(polls.activeTimerCount).toBe(0)
})
