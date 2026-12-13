import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_AUTH_BLOCK_QUIET_MS } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import { createHookListenerState } from '../../../../../shared/agent-hook-listener/listener-state'
import { normalizeClaudeEvent } from '../../../../../shared/agent-hook-listener/providers/claude/claude-events'
import { useAppStore } from '@/store'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'
import type { AgentCompletionStatusSnapshot } from './agent-completion-coordinator-types'
import { subscribePaneAgentStatus } from './hook-lane/agent-hook-completion-notifications'

const cleanups: (() => void)[] = []

const snap = (
  overrides: Partial<AgentCompletionStatusSnapshot> = {}
): AgentCompletionStatusSnapshot => ({
  state: 'blocked',
  prompt: '',
  agentType: 'antigravity',
  ...overrides
})

const authSnap = (at = 1_000): AgentCompletionStatusSnapshot =>
  snap({
    toolInput: 'Sign in required',
    stateStartedAt: at,
    programStatus: { state: 'blocked', kind: 'auth', message: 'Sign in required', observedAt: at }
  })

function createHarness() {
  let current: AgentCompletionStatusSnapshot | undefined
  const listeners = new Set<() => void>()
  const alerts: AgentCompletionStatusSnapshot[] = []
  const coordinator = createAgentCompletionCoordinator({
    paneKey: 'tab-agy:11111111-1111-4111-8111-111111111111',
    statusLane: 'hook',
    getPtyId: () => 'pty-1',
    inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
    dispatchCompletion: () => {},
    dispatchAttention: (_title, meta) => alerts.push(meta.agentStatus),
    readCurrentAgentStatus: () => current,
    subscribeCurrentAgentStatus: (onChange) => {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    isLive: () => true
  })
  cleanups.push(() => coordinator.dispose())
  const setCurrent = (next: AgentCompletionStatusSnapshot | undefined): void => {
    current = next
    Array.from(listeners).forEach((fn) => fn())
  }
  const observe = (next: AgentCompletionStatusSnapshot): void => {
    setCurrent(next)
    coordinator.observeHookStatus(next)
  }
  return { alerts, coordinator, observe, setCurrent }
}

describe('AgentCompletionCoordinator transient auth-block attention', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
  })
  afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn())
    vi.useRealTimers()
  })

  it('suppresses transient blocked:auth and clears timers on session-boundary, working, removal, and dispose', () => {
    const clears: ((h: ReturnType<typeof createHarness>) => void)[] = [
      (h) => h.observe(snap({ state: 'done', sessionBoundary: true })),
      (h) => h.observe(snap({ state: 'working', stateStartedAt: 1_100 })),
      (h) => h.setCurrent(undefined),
      (h) => h.coordinator.dispose()
    ]
    for (const applyClear of clears) {
      const h = createHarness()
      h.observe(authSnap(1_000))
      vi.advanceTimersByTime(100)
      applyClear(h)
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS + 500)
      expect(h.alerts).toHaveLength(0)
    }
  })

  it('alerts after quiet window, flushes on escalation or facet shift, and keeps non-auth waiting immediate', () => {
    const persisted = createHarness()
    persisted.observe(authSnap(1_000))
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS - 1)
    expect(persisted.alerts).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(persisted.alerts).toMatchObject([
      { state: 'blocked', agentType: 'antigravity', toolInput: 'Sign in required' }
    ])

    const escalated = createHarness()
    escalated.observe(authSnap(1_000))
    vi.advanceTimersByTime(100)
    escalated.observe(snap({ state: 'waiting', toolInput: 'Allow bash?', stateStartedAt: 1_100 }))
    expect(escalated.alerts).toMatchObject([{ state: 'waiting', toolInput: 'Allow bash?' }])
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS + 500)
    expect(escalated.alerts).toHaveLength(1)

    const facetShift = createHarness()
    facetShift.observe(authSnap(2_000))
    vi.advanceTimersByTime(100)
    const unnamed = { state: 'blocked' as const, message: 'Rate limited', observedAt: 2_100 }
    facetShift.setCurrent({ ...authSnap(2_000), programStatus: unnamed })
    expect(facetShift.alerts).toMatchObject([{ programStatus: unnamed }])

    const immediate = createHarness()
    immediate.observe(
      snap({ state: 'waiting', toolInput: 'Pick an option', stateStartedAt: 1_000 })
    )
    expect(immediate.alerts).toHaveLength(1)
  })

  it('ignores facet-cleared/idle snapshots for same auth block and re-arms on a new auth block', () => {
    const h = createHarness()
    h.observe(authSnap(1_000))
    vi.advanceTimersByTime(100)
    h.observe(snap({ stateStartedAt: 1_000, programStatus: { state: 'idle', observedAt: 1_100 } }))
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS + 500)
    expect(h.alerts).toHaveLength(0)

    h.observe(authSnap(2_000))
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS - 100)
    h.observe(authSnap(4_900))
    vi.advanceTimersByTime(200)
    expect(h.alerts).toHaveLength(0)
    h.observe(snap({ state: 'working', stateStartedAt: 5_100 }))
    vi.advanceTimersByTime(AGENT_AUTH_BLOCK_QUIET_MS + 500)
    expect(h.alerts).toHaveLength(0)
  })

  it('subscribePaneAgentStatus wakes only for its own pane on real store facet shifts and removals', () => {
    const paneA = 'tab-agy:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const paneB = 'tab-agy:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const store = useAppStore.getState()
    const onChange = vi.fn()
    const unsub = subscribePaneAgentStatus(paneA, onChange)
    cleanups.push(() => {
      unsub()
      useAppStore.getState().removeAgentStatus(paneA)
      useAppStore.getState().removeAgentStatus(paneB)
    })

    store.setAgentStatus(paneB, { state: 'working', prompt: '', agentType: 'antigravity' })
    expect(onChange).toHaveBeenCalledTimes(0)

    store.setAgentStatus(paneA, {
      state: 'blocked',
      prompt: '',
      agentType: 'antigravity',
      toolInput: 'Sign in required',
      programStatus: { state: 'blocked', kind: 'auth', message: 'Sign in required', observedAt: 1 }
    })
    expect(onChange).toHaveBeenCalledTimes(1)

    store.setAgentProgramStatus(paneA, { state: 'blocked', message: 'Rate limited', observedAt: 2 })
    expect(onChange).toHaveBeenCalledTimes(2)

    store.removeAgentStatus(paneA)
    expect(onChange).toHaveBeenCalledTimes(3)
  })
  it('announces only the Claude tool permission still pending after the hook settles', () => {
    const resolved = createHarness()
    const pending = createHarness()
    const listener = createHookListenerState()
    const paneKey = 'pane'
    const tool = {
      tool_name: 'Read',
      tool_input: { file_path: 'example.txt' },
      tool_use_id: 'tool-1'
    }
    const wait = normalizeClaudeEvent(listener, 'PermissionRequest', '', paneKey, tool)
    const resumed = normalizeClaudeEvent(listener, 'PostToolUse', '', paneKey, tool)
    if (!wait || !resumed) {
      throw new Error('Expected both Claude lifecycle updates')
    }

    resolved.observe({ ...wait, stateStartedAt: 1_000 })
    pending.observe({ ...wait, stateStartedAt: 1_000 })
    vi.advanceTimersByTime(400)
    resolved.observe({ ...resumed, stateStartedAt: 1_400 })
    vi.advanceTimersByTime(1_000)

    expect(resolved.alerts).toEqual([])
    expect(pending.alerts).toMatchObject([{ agentType: 'claude', state: 'waiting' }])
  })
})
