import { describe, expect, it } from 'vitest'
import { createHookListenerState } from '../../../listener-state'
import { reduceHostTurnEnd } from '../../../state/agent-hook-turn-end-timing'
import { normalizeClaudeEvent } from '../claude-events'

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

  it('accepts a lead PostToolBatch with a normal tool id on a fresh listener without caching lead state, and drops plugin-only or subagent batches', () => {
    const state = createHookListenerState()
    const leadBatch = normalizeClaudeEvent(state, 'PostToolBatch', '', 'pane-batch', {
      tool_calls: [{ tool_use_id: 'toolu_01abc' }]
    })
    expect(leadBatch?.state).toBe('working')
    expect(state.claudeLeadStateByPaneKey.get('pane-batch')).toBeUndefined()

    const pluginOnly = normalizeClaudeEvent(state, 'PostToolBatch', '', 'pane-plugin', {
      tool_calls: [{ tool_use_id: 'toolu_plugin_abc' }]
    })
    expect(pluginOnly).toBeNull()

    const subagentBatch = normalizeClaudeEvent(state, 'PostToolBatch', '', 'pane-sub', {
      agent_id: 'sub-1',
      tool_calls: [{ tool_use_id: 'toolu_01sub' }]
    })
    expect(subagentBatch).toBeNull()
  })

  it('keeps a finished turn done on post-Stop PostToolUse/PostToolUseFailure without a new turn (#4630)', () => {
    const state = createHookListenerState()
    const paneKey = 'pane-post-stop'
    normalizeClaudeEvent(state, 'UserPromptSubmit', 'summarize changes', paneKey, {})
    const stopped = normalizeClaudeEvent(state, 'Stop', '', paneKey, {
      last_assistant_message: 'Done.'
    })
    expect(stopped?.state).toBe('done')

    // Background plugin PostToolUse without toolu_plugin_ prefix and with no following Stop.
    const bgPostTool = normalizeClaudeEvent(state, 'PostToolUse', '', paneKey, {
      tool_name: 'mcp__plugin_claude-mem_mcp-search__work_state_read',
      tool_use_id: 'toolu_01bgmem'
    })
    expect(bgPostTool?.state).toBe('done')
    expect(state.claudeLeadStateByPaneKey.get(paneKey)?.state).toBe('done')

    const bgPostFail = normalizeClaudeEvent(state, 'PostToolUseFailure', '', paneKey, {
      tool_name: 'mcp__plugin_claude-mem_mcp-search__work_state_read',
      error: 'timeout'
    })
    expect(bgPostFail?.state).toBe('done')
    expect(state.claudeLeadStateByPaneKey.get(paneKey)?.state).toBe('done')

    // A PostToolUse that opens a new turn (new prompt_id before late UserPromptSubmit) still works.
    const openedByNewTurn = normalizeClaudeEvent(
      state,
      'PostToolUse',
      '',
      paneKey,
      { tool_name: 'Read', tool_use_id: 'toolu_01newturn' },
      true
    )
    expect(openedByNewTurn?.state).toBe('working')
    expect(state.claudeLeadStateByPaneKey.get(paneKey)?.state).toBe('working')
  })

  it('does not mint a second turn end on post-Stop PostToolUse -> Stop, while a real second prompt still ends cleanly (#4630)', () => {
    const state = createHookListenerState()
    const paneKey = 'pane-renotify'
    const step = (
      previous:
        | (ReturnType<typeof reduceHostTurnEnd> & {
            payload: NonNullable<ReturnType<typeof normalizeClaudeEvent>>
          })
        | undefined,
      eventName: string,
      prompt: string,
      hookPayload: Record<string, unknown>,
      at: number
    ) => {
      const payload = normalizeClaudeEvent(state, eventName, prompt, paneKey, hookPayload)
      expect(payload).not.toBeNull()
      const reduced = reduceHostTurnEnd(
        previous,
        {
          connectionId: 'local',
          paneKey,
          source: 'claude',
          hookEventName: eventName,
          payload: payload!
        },
        at,
        true
      )
      return { ...reduced, payload: payload! }
    }

    const t1Start = step(undefined, 'UserPromptSubmit', 'fix bug', {}, 1_000)
    expect(t1Start.payload.state).toBe('working')

    const t1Stop = step(t1Start, 'Stop', '', { last_assistant_message: 'Fixed.' }, 2_000)
    expect(t1Stop.payload.state).toBe('done')
    expect(t1Stop.turnEndedAt).toBe(2_000)
    expect(t1Stop.turnEndDisposition).toBe('identified')

    // Claude-Mem background cycle 8s later: PostToolUse -> Stop with no new UserPromptSubmit.
    const bgTool = step(
      t1Stop,
      'PostToolUse',
      '',
      { tool_name: 'mcp__claude-mem__save_observation' },
      10_000
    )
    expect(bgTool.payload.state).toBe('done')
    expect(bgTool.turnEndedAt).toBe(2_000)

    const bgStop = step(bgTool, 'Stop', '', {}, 11_000)
    expect(bgStop.payload.state).toBe('done')
    expect(bgStop.turnEndedAt).toBe(2_000)

    // Genuine second user turn must re-arm and mint a new turnEndedAt.
    const t2Start = step(bgStop, 'UserPromptSubmit', 'add tests', {}, 20_000)
    expect(t2Start.payload.state).toBe('working')

    const t2Stop = step(t2Start, 'Stop', '', { last_assistant_message: 'Added.' }, 25_000)
    expect(t2Stop.payload.state).toBe('done')
    expect(t2Stop.turnEndedAt).toBe(25_000)
    expect(t2Stop.turnEndDisposition).toBe('identified')
  })
})
