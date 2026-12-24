import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentMainAgentVerdict } from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'

it('publishes a failure verdict on an unheld StopFailure', () => {
  const row = normalizeHookPayload(
    createHookListenerState(),
    'muse',
    {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      env: 'env-1',
      payload: JSON.stringify({ hook_event_name: 'StopFailure', session_id: 's1' })
    },
    'env-1'
  )
  expect(row?.payload.state).toBe('done')
  expect(row && agentMainAgentVerdict(row.payload)).toBe('failure')
})

it('ignores a 1.5.5 reminder child that reports the main session id after the turn ended', () => {
  const state = createHookListenerState()
  const hook = (fields: object) =>
    normalizeHookPayload(
      state,
      'muse',
      {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        env: 'env-1',
        payload: JSON.stringify({ session_id: 's1', turn_id: 'child-1', ...fields })
      },
      'env-1'
    )
  expect(hook({ hook_event_name: 'Stop', turn_id: 't1' })?.payload.state).toBe('done')
  hook({
    hook_event_name: 'SubagentStart',
    subagent_id: 'goal-reminder',
    child_session_id: 'child-1'
  })
  expect(hook({ hook_event_name: 'PreToolUse', tool_name: 'submit_reminder_decision' })).toBeNull()
})

describe('a pane with a Muse 1.5.5 child agent', () => {
  const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
  const AGENT = '01a2a55b-f01b-7ce2-9820-a197a74564d5'
  const SIBLING = '01a2a55b-f01b-7ce2-9820-a197a74564d6'
  const SESSION = '00000000-0000-7000-8000-000000000002'
  const MINUTE = 60_000

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  // Muse ids are UUIDv7: they start with their creation time.
  function runAt(ms: number): string {
    return `00000000-${ms.toString(16).padStart(4, '0')}-7000-8000-000000000001`
  }

  // Children report the main session id. A workflow agent's turn_id differs from its child_session_id; a plain subagent's does not.
  function openPane(agentTurn = 'agent-turn', agent_type = 'workflow-subagent') {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    const state = createHookListenerState()
    const send = (fields: object) => {
      const row = normalizeHookPayload(
        state,
        'muse',
        {
          paneKey: PANE_KEY,
          env: 'env-1',
          payload: JSON.stringify({ session_id: SESSION, turn_id: runAt(0), ...fields })
        },
        'env-1'
      )
      if (row) {
        upsertBoundedAgentHookStatus(state, row)
      }
      return row?.payload.state
    }
    const agent = (hook_event_name: string, tool_use_id: string, agent_id = AGENT) =>
      send({
        hook_event_name,
        turn_id: agentTurn,
        agent_id,
        agent_type,
        tool_name: 'bash',
        tool_use_id
      })
    const boundary = (hook_event_name: string, subagent_id = AGENT) =>
      send({
        hook_event_name,
        turn_id: agentTurn,
        subagent_id,
        child_session_id: subagent_id === AGENT ? 'agent-session' : 'sibling-session'
      })
    const notify = (turn_id: string) =>
      send({ hook_event_name: 'Notification', notification_type: 'permission_prompt', turn_id })
    const shown = () => state.lastStatusByPaneKey.get(PANE_KEY)?.payload.state
    send({ hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    boundary('SubagentStart')
    const row = () => state.lastStatusByPaneKey.get(PANE_KEY)?.payload
    return { send, agent, boundary, notify, shown, row }
  }
  const stop = { hook_event_name: 'Stop' }

  it('keeps the main approval prompt waiting while the agent uses tools', () => {
    const { send, agent, notify, shown } = openPane()
    send({ hook_event_name: 'PermissionRequest', tool_name: 'bash', tool_use_id: 'm1' })
    expect(notify(runAt(0))).toBe('waiting')
    agent('PreToolUse', 'a1')
    agent('PostToolUse', 'a1')
    expect(shown()).toBe('waiting')
  })

  it('holds a finished turn until the agent has been silent for ten minutes', () => {
    const { send, agent } = openPane()
    vi.setSystemTime(9 * MINUTE)
    agent('PreToolUse', 'a1')
    vi.setSystemTime(18 * MINUTE)
    expect(send(stop)).toBe('working')
    vi.setSystemTime(19 * MINUTE)
    expect(send(stop)).toBe('done')
  })

  it('holds between two agents, then finishes with the run Muse wakes', () => {
    const { send, agent, boundary } = openPane()
    agent('PreToolUse', 'a1')
    expect(send(stop)).toBe('working')
    boundary('SubagentStop')
    expect(send(stop)).toBe('working')
    expect(send({ ...stop, turn_id: runAt(1) })).toBe('done')
  })

  it('shows the agent approval prompt, then restores the held turn', () => {
    const { send, agent, notify, shown } = openPane('agent-session', 'general-purpose')
    send(stop)
    agent('PermissionRequest', 'a1')
    expect(notify('agent-session')).toBe('waiting')
    expect(notify('agent-session')).toBe('waiting')
    agent('PostToolUse', 'a1')
    expect(shown()).toBe('working')

    agent('PermissionRequest', 'a2')
    notify('agent-session')
    agent('PreToolUse', 'a3')
    expect(shown()).toBe('working')
  })

  it('keeps an interrupted turn working until the agent that outlives it stops', () => {
    const { send, agent, boundary } = openPane('agent-session', 'general-purpose')
    const interrupt = { hook_event_name: 'Interrupt' }
    agent('PreToolUse', 'a1')
    expect(send(interrupt)).toBe('working')
    boundary('SubagentStop')
    expect(send(interrupt)).toBe('done')
  })

  it('returns to working when an agent starts after the turn is shown as done', () => {
    const { send, boundary, shown } = openPane()
    send({ hook_event_name: 'SessionStart' })
    expect(send(stop)).toBe('done')
    boundary('SubagentStart')
    expect(shown()).toBe('working')
  })

  it('holds a stopped subagent only while the main agent has yet to take its result', () => {
    const idle = openPane('agent-session', 'general-purpose')
    idle.send(stop)
    idle.boundary('SubagentStop')
    expect(idle.send(stop)).toBe('working')

    const busy = openPane('agent-session', 'general-purpose')
    busy.boundary('SubagentStop')
    busy.send({ hook_event_name: 'PostToolUse', tool_name: 'bash', tool_use_id: 'm1' })
    expect(busy.send(stop)).toBe('done')

    const answered = openPane('agent-session', 'general-purpose')
    answered.send({ hook_event_name: 'PermissionRequest', tool_name: 'bash', tool_use_id: 'm1' })
    answered.notify(runAt(0))
    answered.boundary('SubagentStop')
    expect(answered.send(stop)).toBe('done')
  })

  it('holds a subagent that stops during the run another one woke', () => {
    const { send, boundary } = openPane('agent-session', 'general-purpose')
    boundary('SubagentStart', SIBLING)
    send(stop)
    vi.setSystemTime(1000)
    boundary('SubagentStop')
    vi.setSystemTime(3000)
    boundary('SubagentStop', SIBLING)
    expect(send({ ...stop, turn_id: runAt(2000) })).toBe('working')
    expect(send({ ...stop, turn_id: runAt(4000) })).toBe('done')
  })

  it('ends a woken run on its interrupt but ignores an older one', () => {
    const { send, boundary, shown } = openPane('agent-session', 'general-purpose')
    send({ ...stop, turn_id: runAt(1000) })
    boundary('SubagentStop')
    send({ hook_event_name: 'Interrupt' })
    expect(shown()).toBe('working')
    expect(send({ hook_event_name: 'Interrupt', turn_id: runAt(2000) })).toBe('done')
  })

  it('keeps the cancellation when an agent starts after an interrupted turn', () => {
    const { send, boundary } = openPane('agent-session', 'general-purpose')
    send({ hook_event_name: 'SessionStart' })
    expect(send({ ...stop, is_interrupt: true })).toBe('done')
    expect(boundary('SubagentStart')).toBe('working')
    boundary('SubagentStop')
    expect(boundary('SubagentStart')).toBe('done')
  })

  it.each([
    ['Interrupt', 'cancellation'],
    ['StopFailure', 'failure']
  ])('keeps the verdict of %s after an agent rebuilds the row', (hook_event_name, verdict) => {
    const { send, agent, notify, row } = openPane('agent-session', 'general-purpose')
    send({ hook_event_name })
    agent('PermissionRequest', 'a1')
    notify('agent-session')
    agent('PostToolUse', 'a1')
    vi.setSystemTime(10 * MINUTE)
    expect(agent('PostToolUse', 'a1')).toBe('done')
    expect(agentMainAgentVerdict(row()!)).toBe(verdict)
  })

  it('ignores a late hook from a child of a replaced session', () => {
    const { send, agent, shown } = openPane()
    send(stop)
    send({ hook_event_name: 'SessionEnd' })
    send({ hook_event_name: 'SessionStart', session_id: 's2' })
    expect(send(stop)).toBe('done')
    agent('PostToolUse', 'a1')
    expect(shown()).toBe('done')
  })

  it('shows the main question after a child approval rebuilt the row', () => {
    using data = mkdtempDisposableSync(join(tmpdir(), 'muse-log-'))
    vi.stubEnv('XDG_DATA_HOME', data.path)
    const dir = join(data.path, 'muse', 'sessions', '1970', '01', '01', SESSION)
    mkdirSync(dir, { recursive: true })
    const log = (kind: string) =>
      appendFileSync(
        join(dir, 'session.jsonl'),
        `${JSON.stringify({ payload: { run_id: runAt(0), event: { kind, prompt_id: 'q1', questions: [] } } })}\n`
      )
    const { send, agent, boundary, notify } = openPane('agent-session', 'general-purpose')
    agent('PermissionRequest', 'a1')
    expect(notify('agent-session')).toBe('waiting')
    const poll = () => agent('PostToolUse', 'a1')
    expect(poll()).toBe('working')
    log('user_input_prompt_requested')
    expect(poll()).toBe('waiting')
    boundary('SubagentStop')
    log('user_input_prompt_settled')
    expect(poll()).toBe('working')
    expect(send(stop)).toBe('done')
  })
})

describe('a greeting Muse answers without a model call or a Stop', () => {
  const SESSION = '00000000-0000-7000-8000-000000000001'

  afterEach(() => vi.unstubAllEnvs())

  function stateAfterLog(event: object, runId: string) {
    using data = mkdtempDisposableSync(join(tmpdir(), 'muse-log-'))
    vi.stubEnv('XDG_DATA_HOME', data.path)
    const dir = join(data.path, 'muse', 'sessions', '1970', '01', '01', SESSION)
    mkdirSync(dir, { recursive: true })
    const row = { payload: { kind: 'run', run_id: runId, event } }
    writeFileSync(join(dir, 'session.jsonl'), `${JSON.stringify(row)}\n`)
    return normalizeHookPayload(
      createHookListenerState(),
      'muse',
      {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        env: 'env-1',
        payload: JSON.stringify({
          hook_event_name: 'UserPromptSubmit',
          session_id: SESSION,
          turn_id: 'run-1',
          prompt: 'hi'
        })
      },
      'env-1'
    )?.payload.state
  }

  it('is done only once the log completes that same run', () => {
    expect(stateAfterLog({ kind: 'terminal', terminal: 'completed' }, 'run-1')).toBe('done')
    expect(stateAfterLog({ kind: 'terminal', terminal: 'completed' }, 'run-0')).toBe('working')
    expect(stateAfterLog({ kind: 'started' }, 'run-1')).toBe('working')
    expect(stateAfterLog({ kind: 'terminal', outcome: 'completed' }, 'run-1')).toBe('working')
  })
})
