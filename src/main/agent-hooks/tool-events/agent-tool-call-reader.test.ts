import { describe, expect, it } from 'vitest'
import { readAgentToolCall, type AgentToolCallOwner } from './agent-tool-call-reader'

function owner(hookEventName: string, paneKey = 'pane-1'): AgentToolCallOwner {
  return { paneKey, worktreeId: 'wt-1', hookEventName }
}

describe('readAgentToolCall', () => {
  it('reports Pi tool_execution_end with the input from the matching start or tool_call', () => {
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
        { payload: { tool_name: 'edit' } },
        owner('tool_execution_end', 'pane-2')
      )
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
      readAgentToolCall('pi', { payload: { tool_name: 'edit' } }, owner('tool_execution_end'))
    ).toEqual({
      phase: 'after',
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
      readAgentToolCall('pi', { payload: { tool_name: 'write' } }, owner('tool_execution_end'))
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'write',
        input: { path: 'src/b.ts', contents: 'next' }
      }
    })
    expect(
      readAgentToolCall('pi', { payload: { tool_name: 'write' } }, owner('tool_execution_end'))
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'write',
        input: null
      }
    })
    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_input: { path: 'a.ts' } } },
        owner('tool_execution_start')
      )
    ).toEqual({
      phase: 'before',
      payload: { agent: 'pi', workspaceId: 'wt-1', tool: 'edit', input: { path: 'a.ts' } }
    })
    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_input: { path: 'b.ts' } } },
        owner('tool_execution_start')
      )
    ).toEqual({
      phase: 'before',
      payload: { agent: 'pi', workspaceId: 'wt-1', tool: 'edit', input: { path: 'b.ts' } }
    })
    expect(
      readAgentToolCall('pi', { payload: { tool_name: 'edit' } }, owner('tool_execution_end'))
    ).toEqual({
      phase: 'after',
      payload: { agent: 'pi', workspaceId: 'wt-1', tool: 'edit', input: { path: 'a.ts' } }
    })
    expect(
      readAgentToolCall('pi', { payload: { tool_name: 'edit' } }, owner('tool_execution_end'))
    ).toEqual({
      phase: 'after',
      payload: { agent: 'pi', workspaceId: 'wt-1', tool: 'edit', input: { path: 'b.ts' } }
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
