import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'

describe('a pane with a Muse 1.5.5 child agent', () => {
  const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
  const AGENT = '01a2a55b-f01b-7ce2-9820-a197a74564d5'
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

  it('holds a finished turn until the agent has been silent for ten minutes', () => {
    const { send, agent } = openPane()
    vi.setSystemTime(9 * MINUTE)
    agent('PreToolUse', 'a1')
    vi.setSystemTime(18 * MINUTE)
    expect(send(stop)).toBe('working')
    vi.setSystemTime(19 * MINUTE)
    expect(send(stop)).toBe('done')
  })

  it('keeps an interrupted turn working until the agent that outlives it stops', () => {
    const { send, agent, boundary } = openPane('agent-session', 'general-purpose')
    const interrupt = { hook_event_name: 'Interrupt' }
    agent('PreToolUse', 'a1')
    expect(send(interrupt)).toBe('working')
    boundary('SubagentStop')
    expect(send(interrupt)).toBe('done')
  })

  it('ends a woken run on its interrupt but ignores an older one', () => {
    const { send, boundary, shown } = openPane('agent-session', 'general-purpose')
    send({ ...stop, turn_id: runAt(1000) })
    boundary('SubagentStop')
    send({ hook_event_name: 'Interrupt' })
    expect(shown()).toBe('working')
    expect(send({ hook_event_name: 'Interrupt', turn_id: runAt(2000) })).toBe('done')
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
})
