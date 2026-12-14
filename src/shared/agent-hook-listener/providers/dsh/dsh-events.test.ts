import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import type { AgentHookEventPayload } from '../../listener-event'
import { DshChildLivenessExpiryTimers } from './dsh-child-liveness-expiry-timers'

const LEAD_ID = 'lead-session-1'
const CHILD_ID = 'child-session-1'

function dshHook(sessionId: string, event: string, extra: Record<string, unknown> = {}) {
  return {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    env: 'test-env',
    payload: {
      hook_event_name: event,
      session_id: sessionId,
      ...extra
    }
  }
}

function sendDsh(
  state: HookListenerState,
  envelope: Record<string, unknown>
): AgentHookEventPayload | null {
  const normalized = normalizeHookPayload(state, 'dsh', envelope, 'test-env')
  if (normalized) {
    admitLegacyAgentStatus(state, 'main-status-update', normalized, {
      kind: 'current-producer',
      servingReadiness: { servingReady: true }
    })
  }
  return normalized
}

describe('normalizeDshEvent background subagent lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps the lead pane working with mainAgent.state=done while a background child runs, then settles to done on SubagentStop while preserving lead session identity', () => {
    const state = createHookListenerState()

    const prompt = sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'delegate work' }))
    expect(prompt?.payload.state).toBe('working')
    expect(prompt?.providerSession?.id).toBe(LEAD_ID)

    // SubagentStart registers the background child without changing pane state.
    expect(sendDsh(state, dshHook(LEAD_ID, 'SubagentStart', { agent_id: CHILD_ID }))).toBeNull()

    // Child's own hooks are suppressed.
    expect(sendDsh(state, dshHook(CHILD_ID, 'PreToolUse', { tool_name: 'bash' }))).toBeNull()
    expect(sendDsh(state, dshHook(CHILD_ID, 'Stop'))).toBeNull()

    // Lead ends its turn while the background child is still running: pane stays working.
    const leadStop = sendDsh(state, dshHook(LEAD_ID, 'Stop'))
    expect(leadStop?.payload.state).toBe('working')
    expect(leadStop?.payload.mainAgent?.state).toBe('done')
    expect(leadStop?.providerSession?.id).toBe(LEAD_ID)

    // Child continues working after lead Stop without flipping pane state.
    expect(sendDsh(state, dshHook(CHILD_ID, 'PostToolUse', { tool_name: 'bash' }))).toBeNull()

    // Last active child finishes: pane settles to done while preserving lead's session id and prompt.
    const childDone = sendDsh(state, dshHook(CHILD_ID, 'SubagentStop', { agent_id: CHILD_ID }))
    expect(childDone?.payload.state).toBe('done')
    expect(childDone?.payload.prompt).toBe('delegate work')
    expect(childDone?.providerSession?.id).toBe(LEAD_ID)

    // Delayed hook from the already-finished child stays suppressed.
    expect(sendDsh(state, dshHook(CHILD_ID, 'PostToolUse', { tool_name: 'read' }))).toBeNull()
  })

  it('preserves running children across a same-lead compact SessionStart, and clears them when a new lead session replaces the pane', () => {
    const state = createHookListenerState()
    const nextLeadId = 'lead-session-2'

    sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'fan out' }))
    sendDsh(state, dshHook(LEAD_ID, 'SubagentStart', { agent_id: CHILD_ID }))
    expect(sendDsh(state, dshHook(LEAD_ID, 'Stop'))?.payload.state).toBe('working')

    // Compact keeps the lead session id; the background child still holds the pane working.
    const compact = sendDsh(state, dshHook(LEAD_ID, 'SessionStart', { source: 'compact' }))
    expect(compact?.payload.state).toBe('working')
    expect(compact?.payload.mainAgent?.state).toBe('done')
    sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'continue' }))
    expect(sendDsh(state, dshHook(LEAD_ID, 'Stop'))?.payload.state).toBe('working')

    // A replacement lead session clears the old lead's running children and ignores their late hooks.
    const replaced = sendDsh(state, dshHook(nextLeadId, 'SessionStart', { source: 'clear' }))
    expect(replaced?.payload.state).toBe('done')
    expect(replaced?.providerSession?.id).toBe(nextLeadId)
    expect(sendDsh(state, dshHook(CHILD_ID, 'PostToolUse', { tool_name: 'bash' }))).toBeNull()
    sendDsh(state, dshHook(nextLeadId, 'UserPromptSubmit', { prompt: 'next task' }))
    expect(sendDsh(state, dshHook(nextLeadId, 'Stop'))?.payload.state).toBe('done')
  })

  it('stops counting a quiet child after the inactivity limit, then counts it again when a fresh hook arrives', () => {
    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    const state = createHookListenerState()
    sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'long call' }))
    sendDsh(state, dshHook(LEAD_ID, 'SubagentStart', { agent_id: CHILD_ID }))

    // Past 45 quiet minutes, the child stops holding the lead open.
    now += 46 * 60 * 1000
    expect(sendDsh(state, dshHook(LEAD_ID, 'Stop'))?.payload.state).toBe('done')

    // The child wakes up and emits a fresh hook without resurrecting the finished pane on its own.
    now += 60 * 1000
    expect(sendDsh(state, dshHook(CHILD_ID, 'PreToolUse', { tool_name: 'bash' }))).toBeNull()

    // On the lead's next turn, the active child counts again until SubagentStop.
    sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'check in' }))
    expect(sendDsh(state, dshHook(LEAD_ID, 'Stop'))?.payload.state).toBe('working')
    expect(
      sendDsh(state, dshHook(CHILD_ID, 'SubagentStop', { agent_id: CHILD_ID }))?.payload.state
    ).toBe('done')
  })

  it('expires a silently exited idle child after 45 minutes without another hook', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const state = createHookListenerState()
    const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
    const timers = new DshChildLivenessExpiryTimers(state)
    const publish = (row: AgentHookEventPayload): void => {
      admitLegacyAgentStatus(state, 'main-status-update', row, {
        kind: 'current-producer',
        servingReadiness: { servingReady: true }
      })
      timers.arm(row.paneKey, publish)
    }

    sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'silent child' }))
    sendDsh(state, dshHook(LEAD_ID, 'SubagentStart', { agent_id: CHILD_ID }))
    expect(sendDsh(state, dshHook(LEAD_ID, 'Stop'))?.payload.state).toBe('working')
    timers.arm(paneKey, publish)

    vi.advanceTimersByTime(44 * 60 * 1000)
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('working')

    vi.advanceTimersByTime(60 * 1000)
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('done')
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.prompt).toBe('silent child')
    expect(state.lastStatusByPaneKey.get(paneKey)?.providerSession?.id).toBe(LEAD_ID)
    timers.clearAll()
  })

  it('holds an open-tool child up to 4 hours and shortens the deadline to 45 minutes once PostToolUse closes it', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)

    const state = createHookListenerState()
    const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
    const timers = new DshChildLivenessExpiryTimers(state)
    const publish = (row: AgentHookEventPayload): void => {
      admitLegacyAgentStatus(state, 'main-status-update', row, {
        kind: 'current-producer',
        servingReadiness: { servingReady: true }
      })
      timers.arm(row.paneKey, publish)
    }

    sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'long tool child' }))
    sendDsh(state, dshHook(LEAD_ID, 'SubagentStart', { agent_id: 'child-session-2' }))
    sendDsh(state, dshHook('child-session-2', 'PreToolUse', { tool_name: 'bash' }))
    expect(sendDsh(state, dshHook(LEAD_ID, 'Stop'))?.payload.state).toBe('working')
    timers.arm(paneKey, publish)

    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('working')

    sendDsh(state, dshHook('child-session-2', 'PostToolUse', { tool_name: 'bash' }))
    timers.arm(paneKey, publish)
    vi.advanceTimersByTime(44 * 60 * 1000)
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('working')
    vi.advanceTimersByTime(60 * 1000)
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('done')

    // A permanently wedged open tool still expires at the 4-hour hard limit.
    sendDsh(state, dshHook(LEAD_ID, 'UserPromptSubmit', { prompt: 'wedged tool child' }))
    sendDsh(state, dshHook(LEAD_ID, 'SubagentStart', { agent_id: 'child-session-3' }))
    sendDsh(state, dshHook('child-session-3', 'PreToolUse', { tool_name: 'bash' }))
    expect(sendDsh(state, dshHook(LEAD_ID, 'Stop'))?.payload.state).toBe('working')
    timers.arm(paneKey, publish)

    vi.advanceTimersByTime(4 * 60 * 60 * 1000 - 1000)
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('working')
    vi.advanceTimersByTime(1000)
    expect(state.lastStatusByPaneKey.get(paneKey)?.payload.state).toBe('done')
    timers.clearAll()
  })
})
