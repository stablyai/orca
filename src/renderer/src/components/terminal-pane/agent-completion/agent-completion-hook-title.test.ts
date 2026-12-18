// A hook status without its agent must not title the banner with the raw pane key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import type { AgentCompletionStatusSnapshot } from './agent-completion-coordinator-types'

const PANE_KEY = 'tab-wsl:11111111-1111-4111-8111-111111111111'
const cleanups: (() => void)[] = []

function createHarness() {
  let current: AgentCompletionStatusSnapshot | undefined
  const titles: string[] = []
  const coordinator = createAgentCompletionCoordinator({
    paneKey: PANE_KEY,
    statusLane: 'hook',
    getPtyId: () => 'pty-1',
    inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
    dispatchCompletion: (title) => titles.push(title),
    dispatchAttention: (title) => titles.push(title),
    readCurrentAgentStatus: () => current,
    subscribeCurrentAgentStatus: () => () => {},
    isLive: () => true
  })
  cleanups.push(() => coordinator.dispose())
  const observe = (
    next: AgentCompletionStatusSnapshot,
    row: AgentCompletionStatusSnapshot | undefined = next
  ): void => {
    current = row
    coordinator.observeHookStatus(next)
  }
  return { titles, observe }
}

describe('hook completion banner title', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
  })
  afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn())
    vi.useRealTimers()
  })

  it('takes the pane row agent when the status omits its own', () => {
    const h = createHarness()
    h.observe({ state: 'working', prompt: 'build it', agentType: 'claude', stateStartedAt: 1_000 })
    vi.advanceTimersByTime(2_000)
    const done = { state: 'done' as const, prompt: 'build it', stateStartedAt: 3_000 }
    h.observe(done, { ...done, agentType: 'claude' })
    vi.advanceTimersByTime(5_000)
    expect(h.titles).toEqual(['claude'])
  })

  it('falls back to a generic agent label, never the pane key, when nothing names the agent', () => {
    const h = createHarness()
    h.observe({ state: 'working', prompt: 'build it', agentType: 'claude', stateStartedAt: 1_000 })
    vi.advanceTimersByTime(2_000)
    h.observe({ state: 'waiting', prompt: 'build it', stateStartedAt: 3_000 })
    vi.advanceTimersByTime(5_000)
    expect(h.titles).toEqual(['Agent'])
  })
})
