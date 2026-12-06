import { describe, expect, it } from 'vitest'
import { admitLegacyAgentStatus, createHookListenerState } from '../../../listener-state'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../../agent-status/transport/agent-status-legacy-adapter'
import { normalizeAgentStatusPayload } from '../../../../agent-status/contracts/agent-status-types'
import { normalizeClaudeEvent } from '../claude-events'
import { retainClaudeLeadModel } from './claude-roster-state'

describe('Claude post-Stop plugin tool calls', () => {
  it('never invents working when a plugin tool call arrives with no cached lead state', () => {
    const state = createHookListenerState()
    const payload = normalizeClaudeEvent(state, 'PreToolUse', '', 'pane-1', {
      tool_name: 'Read',
      tool_use_id: 'toolu_plugin_abc123'
    })
    expect(payload).toBeNull()
    expect(state.claudeLeadStateByPaneKey.get('pane-1')).toBeUndefined()
  })

  it('restores done after a post-Stop plugin PermissionRequest is approved', () => {
    const state = createHookListenerState()
    normalizeClaudeEvent(state, 'UserPromptSubmit', 'hello', 'pane-1', {})
    normalizeClaudeEvent(state, 'Stop', '', 'pane-1', {})
    expect(state.claudeLeadStateByPaneKey.get('pane-1')?.state).toBe('done')

    const waiting = normalizeClaudeEvent(state, 'PermissionRequest', '', 'pane-1', {
      tool_name: 'Bash',
      tool_use_id: 'toolu_plugin_perm1'
    })
    expect(waiting?.state).toBe('waiting')

    const afterPost = normalizeClaudeEvent(state, 'PostToolUse', '', 'pane-1', {
      tool_name: 'Bash',
      tool_use_id: 'toolu_plugin_perm1'
    })
    expect(afterPost?.state).toBe('done')
    expect(state.claudeLeadStateByPaneKey.get('pane-1')?.state).toBe('done')
  })

  it('restores done after a post-Stop plugin AskUserQuestion is answered', () => {
    const state = createHookListenerState()
    normalizeClaudeEvent(state, 'UserPromptSubmit', 'hello', 'pane-2', {})
    normalizeClaudeEvent(state, 'Stop', '', 'pane-2', {})

    const waiting = normalizeClaudeEvent(state, 'PreToolUse', '', 'pane-2', {
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_plugin_ask1'
    })
    expect(waiting?.state).toBe('waiting')

    const afterAnswer = normalizeClaudeEvent(state, 'PostToolUse', '', 'pane-2', {
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_plugin_ask1'
    })
    expect(afterAnswer?.state).toBe('done')
    expect(state.claudeLeadStateByPaneKey.get('pane-2')?.state).toBe('done')
  })

  it('normalizes hook strings and lead model identically to normalizeAgentStatusPayload while reusing frozen mainAgent', () => {
    const state = createHookListenerState()
    const first = normalizeClaudeEvent(state, 'UserPromptSubmit', 'hello\nworld', 'pane-3', {
      model: '  claude-opus-4\nrogue  '
    })
    expect(first).not.toBeNull()
    expect(first).toEqual(normalizeAgentStatusPayload(first))
    expect(first?.model).toBe('claude-opus-4 rogue')

    expect(
      admitLegacyAgentStatus(
        state,
        'main-status-update',
        {
          paneKey: 'pane-3',
          tabId: 'tab-3',
          worktreeId: 'wt-3',
          connectionId: null,
          payload: first!
        },
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
    ).toBe(true)
    retainClaudeLeadModel(state, 'pane-3', '  claude-sonnet-4\nline2  ')

    const second = normalizeClaudeEvent(state, 'PreToolUse', '', 'pane-3', {
      tool_name: 'Bash\nTool',
      tool_input: { command: 'ls\n-la' }
    })
    expect(second).not.toBeNull()
    expect(second).toEqual(normalizeAgentStatusPayload(second))
    expect(second?.model).toBe('claude-sonnet-4 line2')
    expect(second?.mainAgent).toBe(state.lastStatusByPaneKey.get('pane-3')?.payload.mainAgent)
  })
})
