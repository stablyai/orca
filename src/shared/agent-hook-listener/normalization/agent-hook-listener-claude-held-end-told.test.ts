import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeHookPayload } from './normalize-hook-payload'
import {
  admitLegacyAgentStatus,
  createHookListenerState,
  type HookListenerState
} from '../listener-state'
import type { AgentHookEventPayload } from '../listener-event'
import { makePaneKey } from '../../workspace-layout/stable-pane-id'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../agent-status/transport/agent-status-legacy-adapter'
import { ClaudeOwedNotificationExpiryTimers } from '../providers/claude/background-tasks/claude-owed-notification-expiry-timers'
import { RelayProviderHookNormalization } from '../../../wsl-guest/agent-hooks/status/agent-hook-provider-normalization'

const PANE_KEY = makePaneKey('claude-held-end', '33333333-3333-4333-8333-333333333333')
const EARLIER = '3e8f5a21-9c4d-4b7e-a610-d52c8f1b9e04'
const FIRST = '0b6f1a52-2f43-4f0e-9d55-0c9f6a1e2b31'
const SECOND = '7c2e9d14-81a0-4b6b-a3c5-5e0d2f9b4a77'
const THIRD = '4a9c1e80-6b2d-4f3a-9e12-8d5c7a3b6f90'
const FOURTH = '9f1d4b62-3e8a-4c7f-b201-6a8e5d9c3f14'
const SHELL = {
  id: 'b8rs2wmxg',
  type: 'shell',
  status: 'running',
  description: 'Sleep for 15 seconds',
  command: 'sleep 15'
}
const SECOND_SHELL = {
  id: 'c9st3xnyh',
  type: 'shell',
  status: 'running',
  description: 'Sleep for 15 seconds',
  command: 'sleep 15'
}
const AGENT = 'a9de070bc47af3cd6'
const notified = (id: string) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>`

// Claude runs Orca's prompt hook without waiting, so a turn's prompt event can arrive after its Stop.
// A WSL/SSH relay folds Claude events in a provider view whose rows lag the ones it committed.
describe.each([
  ['on the desktop', false],
  ['on a relay host', true]
])('a held person end whose running shell ends before the next turn %s', (_host, relayed) => {
  let state: HookListenerState
  let relay: RelayProviderHookNormalization
  let published: AgentHookEventPayload[] = []
  let timers: ClaudeOwedNotificationExpiryTimers

  // Hosts store each row before desktop and phone see it; these tests store every row the same way.
  function store(entry: AgentHookEventPayload): void {
    expect(
      admitLegacyAgentStatus(
        state,
        'main-status-update',
        entry,
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
    ).toBe(true)
  }

  function told(payload: Record<string, unknown>): AgentHookEventPayload['payload'] | undefined {
    vi.advanceTimersByTime(10)
    const body = { paneKey: PANE_KEY, payload: { session_id: 'session-a', ...payload } }
    const row = (
      relayed
        ? relay.normalize(state, 'claude', body, 'production')
        : normalizeHookPayload(state, 'claude', body, 'production', { isReplay: false })
    )?.payload
    if (row) {
      store({ paneKey: PANE_KEY, connectionId: null, payload: row })
    }
    return row
  }

  /** Rows the expiry timers publish (and the host stores) in the next `ms`. */
  function expire(ms: number): AgentHookEventPayload[] {
    const from = published.length
    timers.arm(PANE_KEY, (row) => {
      published.push(row)
      store(row)
    })
    vi.advanceTimersByTime(ms)
    return published.slice(from)
  }

  /** The person's turn ends, its prompt event late, while a shell runs; the shell then ends, owing its notification. */
  function heldEndLeftOwed(): void {
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    expect(told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [] })).toMatchObject(
      { state: 'working', claudeTaskWakeupPending: 'notification' }
    )
  }

  /** An earlier person turn whose background agent ended unannounced; its lease lapses, yet it can still wake the lead. */
  function agentLeaseLapsed(): void {
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: EARLIER, prompt: 'research' })
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: EARLIER,
      tool_name: 'Agent',
      tool_response: { isAsync: true, status: 'async_launched', agentId: AGENT }
    })
    told({ hook_event_name: 'SubagentStart', agent_id: AGENT })
    told({ hook_event_name: 'SubagentStop', agent_id: AGENT, background_tasks: [] })
    expect(
      told({ hook_event_name: 'Stop', prompt_id: EARLIER, background_tasks: [] })
    ).toMatchObject({ state: 'working', turnCompletedAt: undefined })
    expect(expire(120_000).at(-1)?.payload.state).toBe('done')
  }

  function wakeup(promptId: string, id: string): AgentHookEventPayload['payload'] | undefined {
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: promptId, prompt: notified(id) })
    return told({ hook_event_name: 'Stop', prompt_id: promptId, background_tasks: [] })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    state = createHookListenerState()
    relay = new RelayProviderHookNormalization()
    published = []
    timers = new ClaudeOwedNotificationExpiryTimers(state)
    return () => {
      timers.clearAll()
      vi.useRealTimers()
    }
  })

  it('announces the person’s end with the wakeup that starts first', () => {
    heldEndLeftOwed()
    const end = wakeup(SECOND, SHELL.id)
    expect(end?.state).toBe('done')
    expect(end?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('announces it with the wakeup after the prompt event wait expires', () => {
    heldEndLeftOwed()
    expect(expire(5_000)).toEqual([])
    const end = wakeup(SECOND, SHELL.id)
    expect(end?.state).toBe('done')
    expect(end?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('announces it with the wakeup after the person’s late prompt event', () => {
    heldEndLeftOwed()
    expect(
      told({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
        ?.turnCompletedAt
    ).toBeUndefined()
    const end = wakeup(SECOND, SHELL.id)
    expect(end?.state).toBe('done')
    expect(end?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('keeps the wakeup quiet when the late prompt event says a task started the held turn', () => {
    heldEndLeftOwed()
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: notified('earlier') })
    expect(wakeup(SECOND, SHELL.id)?.mainAgent).toMatchObject({ state: 'done', taskWakeup: true })
  })

  it.each([
    ['an end left untold at its Stop', false],
    ['a held end left untold when its prompt event wait expired', true]
  ])('keeps a late wakeup quiet once the all-clear for %s is stored', (_label, held) => {
    agentLeaseLapsed()
    if (held) {
      heldEndLeftOwed()
      expect(expire(5_000)).toEqual([])
      expect(expire(120_000).at(-1)?.payload.state).toBe('done')
    }
    expect(wakeup(SECOND, AGENT)?.mainAgent).toMatchObject({ state: 'done', taskWakeup: true })
  })

  it('keeps a later wakeup quiet once the held end’s own all-clear is stored', () => {
    agentLeaseLapsed()
    told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    expect(told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [] })?.state).toBe(
      'done'
    )
    expect(wakeup(SECOND, AGENT)?.mainAgent).toMatchObject({ state: 'done', taskWakeup: true })
  })

  it('keeps a late shell wakeup quiet once the expired shell’s all-clear is stored', () => {
    heldEndLeftOwed()
    expect(expire(5_000)).toEqual([])
    expect(expire(120_000).at(-1)?.payload.state).toBe('done')
    expect(wakeup(SECOND, SHELL.id)?.mainAgent).toMatchObject({ state: 'done', taskWakeup: true })
  })

  it('preserves a held end when a wakeup starts during an open child permission prompt', () => {
    heldEndLeftOwed()
    told({
      hook_event_name: 'PermissionRequest',
      agent_id: 'child-1',
      tool_name: 'Bash',
      tool_use_id: 'perm-1',
      prompt_id: FIRST
    })
    const end = wakeup(SECOND, SHELL.id)
    expect(end?.state).toBe('done')
    expect(end?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('preserves StopFailure completion after held Stop without duplicating repeated StopFailure', () => {
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'research' })
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Agent',
      tool_response: { isAsync: true, status: 'async_launched', agentId: AGENT }
    })
    told({ hook_event_name: 'SubagentStart', agent_id: AGENT })
    const stopped = told({
      hook_event_name: 'Stop',
      prompt_id: FIRST,
      background_tasks: [{ id: AGENT, type: 'subagent', status: 'running' }]
    })
    expect(stopped?.turnCompletedAt).toBeUndefined()
    const failed = told({
      hook_event_name: 'StopFailure',
      prompt_id: FIRST,
      error: 'rate_limit',
      background_tasks: [{ id: AGENT, type: 'subagent', status: 'running' }]
    })
    expect(typeof failed?.turnCompletedAt).toBe('number')
    expect(failed?.mainAgent).toMatchObject({ state: 'done', outcome: 'failure' })

    told({ hook_event_name: 'SubagentStop', agent_id: AGENT, background_tasks: [] })
    const repeatedFailure = told({
      hook_event_name: 'StopFailure',
      prompt_id: FIRST,
      error: 'rate_limit',
      background_tasks: []
    })
    expect(repeatedFailure?.turnCompletedAt).toBe(failed?.turnCompletedAt)
  })

  it('preserves monitoring completion on a Stop-hook continuation without un-deduping plain Stop repeats', () => {
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'monitor' })
    const firstStop = told({
      hook_event_name: 'Stop',
      prompt_id: FIRST,
      background_tasks: [{ id: AGENT, type: 'subagent', status: 'running' }, SHELL]
    })
    expect(firstStop?.turnCompletedAt).toBeUndefined()

    const continuation = told({
      hook_event_name: 'Stop',
      prompt_id: FIRST,
      stop_hook_active: true,
      background_tasks: [SHELL]
    })
    expect(typeof continuation?.turnCompletedAt).toBe('number')
    expect(continuation).toMatchObject({ state: 'working', workingMode: 'monitoring' })

    const repeatedAfterContinuation = told({
      hook_event_name: 'Stop',
      prompt_id: FIRST,
      background_tasks: []
    })
    expect(repeatedAfterContinuation?.turnCompletedAt).toBe(continuation?.turnCompletedAt)
  })

  it('clears untold completion debt once a Stop-hook continuation stamps completion', () => {
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'monitor' })
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    expect(
      told({
        hook_event_name: 'Stop',
        prompt_id: FIRST,
        background_tasks: [{ id: AGENT, type: 'subagent', status: 'running' }, SHELL]
      })?.turnCompletedAt
    ).toBeUndefined()
    expect(
      typeof told({
        hook_event_name: 'Stop',
        prompt_id: FIRST,
        stop_hook_active: true,
        background_tasks: [SHELL]
      })?.turnCompletedAt
    ).toBe('number')
    expect(wakeup(SECOND, SHELL.id)?.mainAgent).toMatchObject({ state: 'done', taskWakeup: true })
  })

  it('keeps StopFailure deduplication across an interleaved repeated Stop', () => {
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    const failed = told({
      hook_event_name: 'StopFailure',
      prompt_id: FIRST,
      error: 'rate_limit',
      background_tasks: [SHELL]
    })
    expect(typeof failed?.turnCompletedAt).toBe('number')
    told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    const repeatedFailure = told({
      hook_event_name: 'StopFailure',
      prompt_id: FIRST,
      error: 'rate_limit',
      background_tasks: [SHELL]
    })
    expect(repeatedFailure?.turnCompletedAt).toBe(failed?.turnCompletedAt)
  })

  it('does not stamp completion when a late human prompt joins a wakeup with a running subagent', () => {
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: EARLIER, prompt: 'start' })
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: EARLIER,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    told({ hook_event_name: 'Stop', prompt_id: EARLIER, background_tasks: [SHELL] })
    told({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: notified(SHELL.id) })
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Agent',
      tool_response: { isAsync: true, status: 'async_launched', agentId: AGENT }
    })
    told({ hook_event_name: 'SubagentStart', agent_id: AGENT })
    told({
      hook_event_name: 'Stop',
      prompt_id: FIRST,
      background_tasks: [{ id: AGENT, type: 'subagent', status: 'running' }]
    })
    const joined = told({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: FIRST,
      prompt: 'follow up'
    })
    expect(joined?.state).toBe('working')
    expect(joined?.turnCompletedAt).toBeUndefined()
  })

  it('retires untold completion debt on late-prompt done before the next unclassified turn', () => {
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    told({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })
    expect(
      told({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: notified(SHELL.id) })
        ?.state
    ).toBe('done')

    vi.advanceTimersByTime(2_000)
    store({
      paneKey: PANE_KEY,
      connectionId: null,
      payload: { state: 'working', prompt: 'next' }
    })

    told({
      hook_event_name: 'PreToolUse',
      prompt_id: THIRD,
      tool_name: 'Bash',
      tool_input: { command: SECOND_SHELL.command, run_in_background: true }
    })
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: THIRD,
      tool_name: 'Bash',
      tool_input: { command: SECOND_SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SECOND_SHELL.id }
    })
    const stopped = told({
      hook_event_name: 'Stop',
      prompt_id: THIRD,
      background_tasks: [SECOND_SHELL]
    })
    expect(stopped?.turnCompletedAt).toBeUndefined()

    const end = wakeup(FOURTH, SECOND_SHELL.id)
    expect(end?.state).toBe('done')
    expect(end?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('does not stamp on 5s release when a subagent starts inside the release window', () => {
    told({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    told({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    told({ hook_event_name: 'SubagentStart', agent_id: AGENT })
    expect(expire(5_000)).toEqual([])
    expect(state.claudeLeadStateByPaneKey.get(PANE_KEY)?.turnCompletedAt).toBeUndefined()
    expect(state.lastStatusByPaneKey.get(PANE_KEY)?.payload.turnCompletedAt).toBeUndefined()
  })
})
