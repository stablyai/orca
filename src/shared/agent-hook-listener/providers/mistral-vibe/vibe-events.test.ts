import { describe, expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
import { upsertBoundedAgentHookStatus } from '../../state/agent-hook-status-cache'

const PANE_KEY = 'tab-1:22222222-2222-4222-8222-222222222222'
const SESSION = 'vibe-session-1'
const FOLDER = '/home/u/.vibe/logs/session/unified/vibe-session-1'

// Vibe 3.2.9's stdin payloads: every event names the session, its folder and the working folder.
function openPane() {
  const state = createHookListenerState()
  const send = (fields: Record<string, unknown>) => {
    const row = normalizeHookPayload(
      state,
      'mistral-vibe',
      {
        paneKey: PANE_KEY,
        env: 'env-1',
        payload: JSON.stringify({
          session_id: SESSION,
          transcript_path: FOLDER,
          cwd: '/work/app',
          parent_session_id: null,
          ...fields
        })
      },
      'env-1'
    )
    if (row) {
      upsertBoundedAgentHookStatus(state, row)
    }
    return row?.payload
  }
  return { send }
}

describe('Mistral Vibe hook events', () => {
  it('reports a turn: prompt, tool, approval, and the reply at its end', () => {
    const { send } = openPane()
    const turn = { agent_name: 'main', turn_id: 't1' }
    expect(
      send({ ...turn, hook_event_name: 'pre_agent', input_kind: 'user', prompt: 'list files' })
    ).toMatchObject({ state: 'working', prompt: 'list files', agentType: 'mistral-vibe' })
    expect(
      send({
        hook_event_name: 'pre_tool',
        tool_name: 'bash',
        tool_call_id: 'c1',
        tool_input: { command: 'ls -la' }
      })
    ).toMatchObject({ state: 'working', toolName: 'bash', prompt: 'list files' })
    expect(
      send({
        hook_event_name: 'notification',
        notification_type: 'approval_requested',
        message: 'Approve bash?',
        agent_name: 'main',
        tool_name: 'bash'
      })
    ).toMatchObject({ state: 'waiting', toolName: 'bash' })
    expect(
      send({
        hook_event_name: 'post_tool',
        tool_name: 'bash',
        tool_call_id: 'c1',
        tool_status: 'success',
        tool_output_text: 'a.txt'
      })
    ).toMatchObject({ state: 'working' })
    expect(
      send({ ...turn, hook_event_name: 'post_agent', response_text: 'There is one file, a.txt.' })
    ).toMatchObject({ state: 'done', lastAssistantMessage: 'There is one file, a.txt.' })
  })

  it('ends a failed turn and waits on a question', () => {
    const { send } = openPane()
    send({ agent_name: 'main', turn_id: 't1', hook_event_name: 'pre_agent', prompt: 'go' })
    expect(
      send({
        hook_event_name: 'notification',
        notification_type: 'question_asked',
        message: 'Which branch?',
        agent_name: 'main'
      })
    ).toMatchObject({ state: 'waiting' })
    expect(
      send({
        hook_event_name: 'notification',
        notification_type: 'turn_failed',
        message: 'Rate limited',
        agent_name: 'main'
      })
    ).toMatchObject({ state: 'done', lastAssistantMessage: 'Rate limited' })
  })

  it('ignores a subagent’s child session and a turn_completed restating post_agent', () => {
    const { send } = openPane()
    send({ agent_name: 'main', turn_id: 't1', hook_event_name: 'pre_agent', prompt: 'go' })
    expect(
      send({
        session_id: 'child-1',
        parent_session_id: SESSION,
        hook_event_name: 'pre_tool',
        tool_name: 'grep',
        tool_input: { pattern: 'x' }
      })
    ).toBeUndefined()
    expect(
      send({
        hook_event_name: 'notification',
        notification_type: 'turn_completed',
        agent_name: 'main'
      })
    ).toBeUndefined()
  })

  it('marks a resumed session as a boundary but not a fresh start', () => {
    const { send } = openPane()
    expect(send({ hook_event_name: 'session_start', source: 'startup' })).toBeUndefined()
    expect(send({ hook_event_name: 'session_start', source: 'resume' })).toMatchObject({
      state: 'done'
    })
  })
})
