import { describe, expect, it } from 'vitest'
import { readAgentToolCall, type AgentToolCallOwner } from './agent-tool-call-reader'

function owner(hookEventName: string): AgentToolCallOwner {
  return { paneKey: 'pane-1', worktreeId: 'wt-1', hookEventName }
}

describe('readAgentToolCall', () => {
  it('reports Pi tool events from the fields that post carries', () => {
    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_input: { path: 'src/a.ts' } } },
        owner('tool_execution_start')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'edit',
        input: { path: 'src/a.ts' }
      }
    })
    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'write', tool_input: { path: 'src/b.ts', contents: 'next' } } },
        owner('tool_call')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'write',
        input: { path: 'src/b.ts', contents: 'next' }
      }
    })
    expect(
      readAgentToolCall('pi', { payload: { tool_name: 'edit' } }, owner('tool_execution_end'))
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'edit',
        input: null
      }
    })
    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_input: { path: 'from-end.ts' } } },
        owner('tool_execution_end')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'edit',
        input: { path: 'from-end.ts' }
      }
    })
  })

  it('reads an Antigravity PostToolUse toolCall', () => {
    expect(
      readAgentToolCall(
        'antigravity',
        { payload: { toolCall: { name: 'edit', args: { path: 'src/a.ts' } } } },
        owner('PostToolUse')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'antigravity',
        workspaceId: 'wt-1',
        tool: 'edit',
        input: { path: 'src/a.ts' }
      }
    })
  })
})
