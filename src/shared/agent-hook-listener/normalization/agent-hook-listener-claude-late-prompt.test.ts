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
import {
  clearClaudeAnsweredQuestionWait,
  seedClaudeLeadTurnFromPersistedStatus
} from '../providers/claude/lifecycle/claude-roster-state'
import { ClaudeOwedNotificationExpiryTimers } from '../providers/claude/background-tasks/claude-owed-notification-expiry-timers'

function seedLegacyAgentStatusForTests(
  state: HookListenerState,
  entry: AgentHookEventPayload
): void {
  expect(
    admitLegacyAgentStatus(
      state,
      'main-status-update',
      entry,
      AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
    )
  ).toBe(true)
}

const PANE_KEY = makePaneKey('claude-late-prompt', '22222222-2222-4222-8222-222222222222')
const FIRST = '0b6f1a52-2f43-4f0e-9d55-0c9f6a1e2b31'
const SECOND = '7c2e9d14-81a0-4b6b-a3c5-5e0d2f9b4a77'
const THIRD = 'c41d7e0a-5b9f-4c26-8e13-2a6f0d9b7c58'
const SHELL = {
  id: 'b8rs2wmxg',
  type: 'shell',
  status: 'running',
  description: 'Sleep for 15 seconds',
  command: 'sleep 15'
}

// Claude runs Orca's prompt hook without waiting, so its event can arrive after later events of its turn.
describe('Claude prompt event arriving after its turn', () => {
  let state: HookListenerState

  beforeEach(() => {
    state = createHookListenerState()
  })

  function event(payload: Record<string, unknown>, isReplay = false) {
    return normalizeHookPayload(
      state,
      'claude',
      { paneKey: PANE_KEY, payload: { session_id: 'session-a', ...payload } },
      'production',
      { isReplay }
    )
  }

  function claude(payload: Record<string, unknown>) {
    return event(payload)?.payload
  }

  // Recorded from Claude 2.1.325: a prompt typed mid-turn joins the running turn under its prompt_id,
  // and a background-task wakeup opens a turn under a new one.

  describe('a finished background task’s wakeup after the person’s turn was announced', () => {
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`

    function personTurnHeldByShell(): void {
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
      claude({
        hook_event_name: 'PostToolUse',
        prompt_id: FIRST,
        tool_name: 'Bash',
        tool_input: { command: SHELL.command, run_in_background: true },
        tool_response: { backgroundTaskId: SHELL.id }
      })
      const end = claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
      expect(typeof end?.turnCompletedAt).toBe('number')
    }

    it('marks the wakeup as the agent’s own when its tool call beats its prompt event', () => {
      personTurnHeldByShell()
      claude({
        hook_event_name: 'PreToolUse',
        prompt_id: SECOND,
        tool_name: 'Bash',
        tool_use_id: 'w'
      })
      expect(
        claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })?.mainAgent
      ).toMatchObject({ state: 'working', taskWakeup: true })
      const end = claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })
      expect(end).toMatchObject({ state: 'done', turnCompletedAt: undefined })
      expect(end?.mainAgent).toMatchObject({ state: 'done', taskWakeup: true })
    })

    it('marks the wakeup as the agent’s own when its Stop beats its prompt event', () => {
      personTurnHeldByShell()
      claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })
      const late = claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
      expect(late).toMatchObject({ state: 'done', turnCompletedAt: undefined })
      expect(late?.mainAgent).toMatchObject({ state: 'done', taskWakeup: true })
    })

    it('makes the wakeup the person’s once they type into it', () => {
      personTurnHeldByShell()
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
      claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })
      const joined = claude({
        hook_event_name: 'UserPromptSubmit',
        prompt_id: SECOND,
        prompt: 'also this'
      })
      expect(joined?.state).toBe('done')
      expect(joined?.mainAgent?.taskWakeup).toBeUndefined()
      // A later wakeup notification in the same turn does not take it back.
      expect(
        claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })?.mainAgent
          ?.taskWakeup
      ).toBeUndefined()
    })

    it('makes a wakeup that asks the person for permission theirs', () => {
      personTurnHeldByShell()
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
      claude({ hook_event_name: 'PermissionRequest', prompt_id: SECOND, tool_name: 'Bash' })
      claude({ hook_event_name: 'PostToolUse', prompt_id: SECOND, tool_name: 'Bash' })
      expect(
        claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })?.mainAgent
          ?.taskWakeup
      ).toBeUndefined()
    })

    it('announces a monitoring wakeup the person joins while the shell still runs', () => {
      personTurnHeldByShell()
      const tick = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<event>tick</event>`
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: tick })
      const wakeupEnd = claude({
        hook_event_name: 'Stop',
        prompt_id: SECOND,
        background_tasks: [SHELL]
      })
      expect(wakeupEnd?.turnCompletedAt).toBeUndefined()
      const joined = claude({
        hook_event_name: 'UserPromptSubmit',
        prompt_id: SECOND,
        prompt: 'also this'
      })
      expect(typeof joined?.turnCompletedAt).toBe('number')
      expect(joined?.mainAgent?.taskWakeup).toBeUndefined()
    })

    it('announces a monitoring wakeup the person joined before it ended', () => {
      personTurnHeldByShell()
      const tick = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<event>tick</event>`
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: tick })
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: 'also this' })
      expect(
        claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [SHELL] })
          ?.turnCompletedAt
      ).toEqual(expect.any(Number))
    })

    it('keeps the person’s claim on a wakeup through the wait it was made in', () => {
      personTurnHeldByShell()
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
      claude({ hook_event_name: 'Elicitation', prompt_id: SECOND })
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: 'also this' })
      claude({ hook_event_name: 'ElicitationResult', prompt_id: SECOND })
      expect(
        claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })?.mainAgent
          ?.taskWakeup
      ).toBeUndefined()
    })

    it('starts the person’s next turn with no wakeup mark', () => {
      personTurnHeldByShell()
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
      expect(
        claude({ hook_event_name: 'UserPromptSubmit', prompt_id: THIRD, prompt: 'next' })?.mainAgent
          ?.taskWakeup
      ).toBeUndefined()
    })
  })

  // A short background task can finish before the person's turn ends; that turn's end is only told through the wakeup.
  it('keeps the wakeup that ends a person’s unannounced turn theirs', () => {
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'test it' })
    claude({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    const personEnd = claude({
      hook_event_name: 'Stop',
      prompt_id: FIRST,
      background_tasks: [{ ...SHELL, status: 'completed' }]
    })
    expect(personEnd).toMatchObject({ state: 'working', turnCompletedAt: undefined })

    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
    const wakeupEnd = claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })
    expect(wakeupEnd?.state).toBe('done')
    expect(wakeupEnd?.mainAgent?.taskWakeup).toBeUndefined()
  })

  // Builds without background_tasks never hold the person's end; an unclassified start right after it retracts it.
  it('keeps the person’s news in a wakeup that starts within their quiet window', () => {
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'test it' })
    expect(claude({ hook_event_name: 'Stop', prompt_id: FIRST })?.state).toBe('done')
    claude({
      hook_event_name: 'PreToolUse',
      prompt_id: SECOND,
      tool_name: 'Bash',
      tool_use_id: 'w'
    })
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
    expect(
      claude({ hook_event_name: 'Stop', prompt_id: SECOND })?.mainAgent?.taskWakeup
    ).toBeUndefined()
  })

  it('keeps that news when the person’s own prompt event is missing', () => {
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({ hook_event_name: 'PreToolUse', prompt_id: FIRST, tool_name: 'Bash', tool_use_id: 'a' })
    claude({ hook_event_name: 'Stop', prompt_id: FIRST })
    claude({
      hook_event_name: 'PreToolUse',
      prompt_id: SECOND,
      tool_name: 'Bash',
      tool_use_id: 'b'
    })
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
    expect(
      claude({ hook_event_name: 'Stop', prompt_id: SECOND })?.mainAgent?.taskWakeup
    ).toBeUndefined()
  })

  it('keeps the wakeup quiet when its start already announces the person’s held end', () => {
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    const start = claude({
      hook_event_name: 'PreToolUse',
      prompt_id: SECOND,
      tool_name: 'Bash',
      tool_use_id: 'b'
    })
    expect(typeof start?.turnCompletedAt).toBe('number')
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
    expect(
      claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })?.mainAgent
    ).toMatchObject({ state: 'done', taskWakeup: true })
  })

  it('announces a wakeup the person joins after it carried their held end', () => {
    vi.useFakeTimers()
    try {
      const second = { ...SHELL, id: 'c9second', command: 'sleep 20' }
      const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
      for (const task of [SHELL, second]) {
        claude({
          hook_event_name: 'PostToolUse',
          prompt_id: FIRST,
          tool_name: 'Bash',
          tool_input: { command: task.command, run_in_background: true },
          tool_response: { backgroundTaskId: task.id }
        })
      }
      claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL, second] })
      vi.advanceTimersByTime(10)
      const held = claude({
        hook_event_name: 'Stop',
        prompt_id: SECOND,
        background_tasks: [second]
      })
      expect(typeof held?.turnCompletedAt).toBe('number')
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
      const joined = claude({
        hook_event_name: 'UserPromptSubmit',
        prompt_id: SECOND,
        prompt: 'hi'
      })
      expect(joined?.turnCompletedAt).toBeGreaterThan(held?.turnCompletedAt ?? Infinity)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never announces a cancelled wakeup the person joins late', () => {
    vi.useFakeTimers()
    try {
      const second = { ...SHELL, id: 'c9second', command: 'sleep 20' }
      const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
      for (const task of [SHELL, second]) {
        claude({
          hook_event_name: 'PostToolUse',
          prompt_id: FIRST,
          tool_name: 'Bash',
          tool_input: { command: task.command, run_in_background: true },
          tool_response: { backgroundTaskId: task.id }
        })
      }
      claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL, second] })
      vi.advanceTimersByTime(10)
      const held = claude({
        hook_event_name: 'Stop',
        prompt_id: SECOND,
        background_tasks: [second],
        is_interrupt: true
      })
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
      const joined = claude({
        hook_event_name: 'UserPromptSubmit',
        prompt_id: SECOND,
        prompt: 'hi'
      })
      expect(joined?.turnCompletedAt).toBe(held?.turnCompletedAt)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never lends a restored finished wakeup its quiet to the next turn', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
    seedClaudeLeadTurnFromPersistedStatus(state, PANE_KEY, {
      claudeRunningNonAgentTask: false,
      payload: {
        agentType: 'claude',
        state: 'done',
        mainAgent: { state: 'done', taskWakeup: true, stateStartedAt: 1_000 }
      }
    } as unknown as Parameters<typeof seedClaudeLeadTurnFromPersistedStatus>[2])

    claude({
      hook_event_name: 'PreToolUse',
      prompt_id: THIRD,
      tool_name: 'Bash',
      tool_use_id: 't2'
    })
    const end = claude({ hook_event_name: 'Stop', prompt_id: THIRD, background_tasks: [] })
    expect(end?.state).toBe('done')
    expect(end?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('never lends a finished wakeup its quiet to the next turn on hooks without turn ids', () => {
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({ hook_event_name: 'UserPromptSubmit', prompt: 'watch' })
    claude({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    claude({ hook_event_name: 'Stop', background_tasks: [SHELL] })
    claude({ hook_event_name: 'UserPromptSubmit', prompt: done })
    expect(claude({ hook_event_name: 'Stop', background_tasks: [] })?.mainAgent?.taskWakeup).toBe(
      true
    )

    claude({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2' })
    const end = claude({ hook_event_name: 'Stop', background_tasks: [] })
    expect(end?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('announces a reply seen only as a Stop after a wakeup on hooks without turn ids', () => {
    const second = { ...SHELL, id: 'c9second', command: 'sleep 20' }
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({ hook_event_name: 'UserPromptSubmit', prompt: 'watch' })
    for (const task of [SHELL, second]) {
      claude({
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: task.command, run_in_background: true },
        tool_response: { backgroundTaskId: task.id }
      })
    }
    claude({ hook_event_name: 'Stop', background_tasks: [SHELL, second] })
    claude({ hook_event_name: 'UserPromptSubmit', prompt: done })
    const wakeupEnd = claude({ hook_event_name: 'Stop', background_tasks: [second] })
    expect(wakeupEnd?.mainAgent?.taskWakeup).toBe(true)

    const replyEnd = claude({ hook_event_name: 'Stop', background_tasks: [second] })
    expect(replyEnd?.turnCompletedAt).toEqual(expect.any(Number))
    expect(replyEnd?.mainAgent?.taskWakeup).toBeUndefined()
  })

  it('keeps a wakeup quiet when Claude repeats its Stop', () => {
    const second = { ...SHELL, id: 'c9second', command: 'sleep 20' }
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
    for (const task of [SHELL, second]) {
      claude({
        hook_event_name: 'PostToolUse',
        prompt_id: FIRST,
        tool_name: 'Bash',
        tool_input: { command: task.command, run_in_background: true },
        tool_response: { backgroundTaskId: task.id }
      })
    }
    claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL, second] })
    claude({
      hook_event_name: 'PreToolUse',
      prompt_id: SECOND,
      tool_name: 'Bash',
      tool_use_id: 'w'
    })
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
    claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [second] })
    expect(
      claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [second] })
        ?.turnCompletedAt
    ).toBeUndefined()
  })

  it('keeps a finished wakeup the agent’s own when its notification prompt repeats', () => {
    const second = { ...SHELL, id: 'c9second', command: 'sleep 20' }
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
    for (const task of [SHELL, second]) {
      claude({
        hook_event_name: 'PostToolUse',
        prompt_id: FIRST,
        tool_name: 'Bash',
        tool_input: { command: task.command, run_in_background: true },
        tool_response: { backgroundTaskId: task.id }
      })
    }
    claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL, second] })
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
    claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [second] })

    const repeated = claude({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: SECOND,
      prompt: done
    })
    expect(repeated?.mainAgent?.taskWakeup).toBe(true)
    expect(repeated?.turnCompletedAt).toBeUndefined()
  })

  it('announces a finished wakeup the person joins during a child’s permission prompt', () => {
    const done = `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<event>tick</event>`
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
    claude({
      hook_event_name: 'PostToolUse',
      prompt_id: FIRST,
      tool_name: 'Bash',
      tool_input: { command: SHELL.command, run_in_background: true },
      tool_response: { backgroundTaskId: SHELL.id }
    })
    claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: done })
    claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [SHELL] })
    const ask = { agent_id: 'child-1', tool_name: 'Bash', tool_use_id: 'c1', prompt_id: SECOND }
    claude({ hook_event_name: 'PermissionRequest', ...ask })
    claude({ hook_event_name: 'UserPromptSubmit', prompt_id: SECOND, prompt: 'also this' })

    const answered = claude({ hook_event_name: 'PostToolUse', ...ask })
    expect(typeof answered?.turnCompletedAt).toBe('number')
  })

  it.each([
    ['with a fresh prompt id', { prompt_id: SECOND }],
    ['without a prompt id', {}]
  ])('holds the first Stop seen after a restore %s', (_label, id) => {
    vi.useFakeTimers()
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fixture holding only the fields this path reads
      seedClaudeLeadTurnFromPersistedStatus(state, PANE_KEY, {
        claudeRunningNonAgentTask: false,
        payload: {
          agentType: 'claude',
          state: 'done',
          mainAgent: { state: 'done', stateStartedAt: 1_000 }
        }
      } as unknown as Parameters<typeof seedClaudeLeadTurnFromPersistedStatus>[2])
      const end = claude({ hook_event_name: 'Stop', ...id, background_tasks: [SHELL] })
      seedLegacyAgentStatusForTests(state, {
        paneKey: PANE_KEY,
        connectionId: null,
        payload: { state: 'working', prompt: '', agentType: 'claude' }
      })
      const published: AgentHookEventPayload[] = []
      new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))
      vi.advanceTimersByTime(5_000)

      expect(end?.turnCompletedAt ?? published.at(-1)?.payload.turnCompletedAt).toEqual(
        expect.any(Number)
      )
    } finally {
      vi.useRealTimers()
    }
  })

  describe('a turn whose Stop beats its prompt event while a shell runs', () => {
    function startWatching(): AgentHookEventPayload['payload'] | undefined {
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
      claude({
        hook_event_name: 'PostToolUse',
        prompt_id: FIRST,
        tool_name: 'Bash',
        tool_input: { command: SHELL.command, run_in_background: true },
        tool_response: { backgroundTaskId: SHELL.id }
      })
      const first = claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
      expect(typeof first?.turnCompletedAt).toBe('number')
      const wakeEnd = claude({
        hook_event_name: 'Stop',
        prompt_id: SECOND,
        background_tasks: [SHELL]
      })
      expect(wakeEnd).toMatchObject({ state: 'working', workingMode: 'monitoring' })
      expect(wakeEnd?.turnCompletedAt).toBeUndefined()
      return wakeEnd
    }

    it('announces it as a person’s turn when its prompt event never arrives', () => {
      vi.useFakeTimers()
      try {
        startWatching()
        seedLegacyAgentStatusForTests(state, {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: { state: 'working', prompt: '', agentType: 'claude' }
        })
        const published: AgentHookEventPayload[] = []
        new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))

        vi.advanceTimersByTime(4_000)
        expect(published).toEqual([])
        vi.advanceTimersByTime(1_000)
        expect(typeof published.at(-1)?.payload.turnCompletedAt).toBe('number')
      } finally {
        vi.useRealTimers()
      }
    })

    it('still releases the held end after a child’s permission prompt is answered', () => {
      vi.useFakeTimers()
      try {
        startWatching()
        const ask = { agent_id: 'child-1', tool_name: 'Bash', tool_use_id: 'c1', prompt_id: SECOND }
        claude({ hook_event_name: 'PermissionRequest', ...ask })
        claude({ hook_event_name: 'PostToolUse', ...ask })
        seedLegacyAgentStatusForTests(state, {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: { state: 'working', prompt: '', agentType: 'claude' }
        })
        const published: AgentHookEventPayload[] = []
        new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))

        vi.advanceTimersByTime(5_000)
        expect(typeof published.at(-1)?.payload.turnCompletedAt).toBe('number')
      } finally {
        vi.useRealTimers()
      }
    })

    it('never releases a wakeup’s end set aside by a child’s permission prompt', () => {
      vi.useFakeTimers()
      try {
        startWatching()
        const ask = { agent_id: 'child-1', tool_name: 'Bash', tool_use_id: 'c1', prompt_id: SECOND }
        claude({ hook_event_name: 'PermissionRequest', ...ask })
        claude({
          hook_event_name: 'UserPromptSubmit',
          prompt_id: SECOND,
          prompt: `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<event>tick</event>`
        })
        claude({ hook_event_name: 'PostToolUse', ...ask })
        seedLegacyAgentStatusForTests(state, {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: { state: 'working', prompt: '', agentType: 'claude' }
        })
        const published: AgentHookEventPayload[] = []
        new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))

        vi.advanceTimersByTime(10_000)
        expect(published.map((row) => row.payload.turnCompletedAt).filter(Boolean)).toEqual([])
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps the released end when Claude repeats that Stop', () => {
      vi.useFakeTimers()
      try {
        startWatching()
        seedLegacyAgentStatusForTests(state, {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: { state: 'working', prompt: '', agentType: 'claude' }
        })
        const published: AgentHookEventPayload[] = []
        new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))
        vi.advanceTimersByTime(5_000)
        const released = published.at(-1)?.payload.turnCompletedAt
        expect(typeof released).toBe('number')

        vi.advanceTimersByTime(1_000)
        const repeat = claude({
          hook_event_name: 'Stop',
          prompt_id: SECOND,
          background_tasks: [SHELL]
        })
        expect(repeat?.turnCompletedAt).toBe(released)
        vi.advanceTimersByTime(10_000)
        expect(published.at(-1)?.payload.turnCompletedAt).toBe(released)
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps the released end when Claude repeats that Stop after a child’s answered prompt', () => {
      vi.useFakeTimers()
      try {
        startWatching()
        seedLegacyAgentStatusForTests(state, {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: { state: 'working', prompt: '', agentType: 'claude' }
        })
        const published: AgentHookEventPayload[] = []
        const timers = new ClaudeOwedNotificationExpiryTimers(state)
        timers.arm(PANE_KEY, (row) => published.push(row))
        vi.advanceTimersByTime(5_000)
        const released = published.at(-1)?.payload.turnCompletedAt
        expect(typeof released).toBe('number')

        const ask = { agent_id: 'child-1', tool_name: 'Bash', tool_use_id: 'c1', prompt_id: SECOND }
        claude({ hook_event_name: 'PermissionRequest', ...ask })
        claude({ hook_event_name: 'PostToolUse', ...ask })
        claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [SHELL] })
        timers.arm(PANE_KEY, (row) => published.push(row))
        vi.advanceTimersByTime(10_000)
        expect(
          new Set(published.map((row) => row.payload.turnCompletedAt).filter(Boolean))
        ).toEqual(new Set([released]))
      } finally {
        vi.useRealTimers()
      }
    })

    it('marks the release stamp-only only while it changes nothing but the stamp', () => {
      vi.useFakeTimers()
      try {
        const shown = startWatching()
        expect(shown).toBeDefined()
        // The Stop's own row, as normalization stamped it: the shell is still running.
        const stored = {
          paneKey: PANE_KEY,
          connectionId: null,
          claudeRunningNonAgentTask: true,
          payload: shown!
        }
        seedLegacyAgentStatusForTests(state, stored)
        const published: AgentHookEventPayload[] = []
        new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))

        vi.advanceTimersByTime(5_000)
        const release = published.at(-1)
        expect(release?.turnCompletionOnly).toBe(true)
        expect(typeof release?.payload.turnCompletedAt).toBe('number')
        expect({ ...release?.payload, turnCompletedAt: undefined }).toEqual({
          ...shown,
          turnCompletedAt: undefined
        })
      } finally {
        vi.useRealTimers()
      }
    })

    it('still expires an owed notification after the held end is released on a host that stores no row', () => {
      vi.useFakeTimers()
      try {
        claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'watch' })
        for (const id of [SHELL.id, 'ended-shell']) {
          claude({
            hook_event_name: 'PostToolUse',
            prompt_id: FIRST,
            tool_name: 'Bash',
            tool_input: { command: 'sleep 1', run_in_background: true },
            tool_response: { backgroundTaskId: id }
          })
        }
        claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
        claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [SHELL] })
        seedLegacyAgentStatusForTests(state, {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: { state: 'working', prompt: '', agentType: 'claude' }
        })
        const published: AgentHookEventPayload[] = []
        new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))

        vi.advanceTimersByTime(5_000)
        expect(published).toHaveLength(1)
        vi.advanceTimersByTime(60_000)
        expect(published).toHaveLength(2)
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps a person claim when an answered plugin AskUserQuestion restores a task-wakeup stash', () => {
      claude({ hook_event_name: 'UserPromptSubmit', prompt_id: FIRST, prompt: 'start work' })
      claude({
        hook_event_name: 'PostToolUse',
        prompt_id: FIRST,
        tool_name: 'Bash',
        tool_input: { command: 'sleep 1', run_in_background: true },
        tool_response: { backgroundTaskId: SHELL.id }
      })
      claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
      claude({
        hook_event_name: 'UserPromptSubmit',
        prompt_id: SECOND,
        prompt: `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
      })
      claude({
        hook_event_name: 'PreToolUse',
        prompt_id: SECOND,
        tool_name: 'AskUserQuestion',
        tool_use_id: 'toolu_plugin_ask_1',
        tool_input: { questions: [{ question: 'Proceed?' }] }
      })
      const restored = clearClaudeAnsweredQuestionWait(state, PANE_KEY)
      expect(restored.mainAgent?.taskWakeup).toBeUndefined()
      const stop = claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })
      expect(stop?.mainAgent?.taskWakeup).toBeUndefined()
    })

    it('keeps a person’s held end when the last child ends before the owed-notification wakeup starts', () => {
      claude({
        hook_event_name: 'PostToolUse',
        prompt_id: FIRST,
        tool_name: 'Bash',
        tool_input: { command: SHELL.command, run_in_background: true },
        tool_response: { backgroundTaskId: SHELL.id }
      })
      claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
      // The running shell finishes before the 5 s expiry, leaving only its owed notification.
      const shellDone = claude({
        hook_event_name: 'Stop',
        prompt_id: FIRST,
        background_tasks: []
      })
      expect(shellDone?.state).toBe('working')
      expect(shellDone?.claudeTaskWakeupPending).toBe('notification')

      // The owed-notification wakeup starts before expiry and must carry the person's unannounced end.
      claude({
        hook_event_name: 'UserPromptSubmit',
        prompt_id: SECOND,
        prompt: `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
      })
      const wakeupEnd = claude({ hook_event_name: 'Stop', prompt_id: SECOND, background_tasks: [] })
      expect(wakeupEnd?.state).toBe('done')
      expect(wakeupEnd?.mainAgent?.taskWakeup).toBeUndefined()
    })

    it('keeps a person’s held end when the 5 s expiry fires after the last child ends with an owed notification', () => {
      vi.useFakeTimers()
      try {
        claude({
          hook_event_name: 'PostToolUse',
          prompt_id: FIRST,
          tool_name: 'Bash',
          tool_input: { command: SHELL.command, run_in_background: true },
          tool_response: { backgroundTaskId: SHELL.id }
        })
        claude({ hook_event_name: 'Stop', prompt_id: FIRST, background_tasks: [SHELL] })
        const shellDone = claude({
          hook_event_name: 'Stop',
          prompt_id: FIRST,
          background_tasks: []
        })
        expect(shellDone?.state).toBe('working')
        expect(shellDone?.claudeTaskWakeupPending).toBe('notification')
        seedLegacyAgentStatusForTests(state, {
          paneKey: PANE_KEY,
          connectionId: null,
          payload: shellDone!
        })

        const published: AgentHookEventPayload[] = []
        new ClaudeOwedNotificationExpiryTimers(state).arm(PANE_KEY, (row) => published.push(row))
        vi.advanceTimersByTime(5_000)

        claude({
          hook_event_name: 'UserPromptSubmit',
          prompt_id: SECOND,
          prompt: `<task-notification>\n<task-id>${SHELL.id}</task-id>\n<status>completed</status>`
        })
        const wakeupEnd = claude({
          hook_event_name: 'Stop',
          prompt_id: SECOND,
          background_tasks: []
        })
        expect(wakeupEnd?.state).toBe('done')
        expect(wakeupEnd?.mainAgent?.taskWakeup).toBeUndefined()
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
