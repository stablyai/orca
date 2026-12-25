import { afterEach, describe, expect, it } from 'vitest'
import { createAgentStatusExtensionHarness } from '../../pi/managed-extensions/agent-status/agent-status-extension-test-harness'
import { createPluginWorkerRuntime } from '../../plugins/workers/child-runtime/plugin-host-runtime'
import {
  pluginCancel,
  pluginEvent,
  pluginRequest,
  pluginResult,
  type PluginEnvelope
} from '../../../shared/plugins/frames/plugin-protocol'
import { readAgentToolCall, type AgentToolCallOwner } from './agent-tool-call-reader'
import { clearAgentToolCallInputs, moveAgentToolCallInputs } from './agent-tool-input-cache'

function owner(hookEventName: string, paneKey = 'pane-1'): AgentToolCallOwner {
  return { paneKey, worktreeId: 'wt-1', hookEventName }
}

function hookResponse(toolHooksWanted: '0' | '1') {
  return {
    ok: true,
    status: 204,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'x-orca-tool-hooks' ? toolHooksWanted : null)
    }
  }
}

function readPostedPayloads(calls: readonly unknown[][]): Record<string, unknown>[] {
  return calls.flatMap((call) => {
    const init = call[1]
    const body = typeof init === 'object' && init !== null && 'body' in init ? init.body : ''
    const parsed: unknown = JSON.parse(String(body))
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'payload' in parsed &&
      typeof parsed.payload === 'object' &&
      parsed.payload !== null
    ) {
      return [Object.fromEntries(Object.entries(parsed.payload))]
    }
    return []
  })
}

afterEach(() => {
  clearAgentToolCallInputs()
})

describe('readAgentToolCall', () => {
  it('maps Pi tool_call to before and correlates tool_execution_end input by toolCallId across nested/concurrent calls', () => {
    expect(
      readAgentToolCall(
        'pi',
        {
          payload: {
            tool_name: 'codemode',
            tool_call_id: 'outer-1',
            tool_input: { code: 'tools.edit(...)' }
          }
        },
        owner('tool_execution_start')
      )
    ).toBeNull()

    expect(
      readAgentToolCall(
        'pi',
        {
          payload: {
            tool_name: 'edit',
            tool_call_id: 'nested-1',
            parent_tool_call_id: 'outer-1',
            tool_input: { path: 'src/a.ts' }
          }
        },
        owner('tool_call')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'edit',
        callId: 'nested-1',
        input: { path: 'src/a.ts' }
      }
    })

    expect(
      readAgentToolCall(
        'pi',
        {
          payload: {
            tool_name: 'edit',
            tool_call_id: 'nested-2',
            parent_tool_call_id: 'outer-1',
            tool_input: { path: 'src/b.ts' }
          }
        },
        owner('tool_call')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'edit',
        callId: 'nested-2',
        input: { path: 'src/b.ts' }
      }
    })

    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_call_id: 'nested-2' } },
        owner('tool_execution_end')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'edit',
        callId: 'nested-2',
        input: { path: 'src/b.ts' }
      }
    })

    moveAgentToolCallInputs('pane-1', 'pane-2')
    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'codemode', tool_call_id: 'outer-1' } },
        owner('tool_execution_end', 'pane-2')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'codemode',
        callId: 'outer-1',
        input: { code: 'tools.edit(...)' }
      }
    })

    // Without a callId, unrelated calls never inherit another call's cached input.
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
  })

  it('caps cached Pi tool inputs and clears them on agent_end', () => {
    for (let index = 0; index < 520; index += 1) {
      readAgentToolCall(
        'pi',
        {
          payload: {
            tool_name: 'edit',
            tool_call_id: `call-${index}`,
            tool_input: { index }
          }
        },
        owner('tool_call')
      )
    }

    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_call_id: 'call-0' } },
        owner('tool_execution_end')
      )?.payload.input
    ).toBeNull()

    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_call_id: 'call-519' } },
        owner('tool_execution_end')
      )?.payload.input
    ).toEqual({ index: 519 })

    expect(readAgentToolCall('pi', { payload: {} }, owner('agent_end'))).toBeNull()
    expect(
      readAgentToolCall(
        'pi',
        { payload: { tool_name: 'edit', tool_call_id: 'call-518' } },
        owner('tool_execution_end')
      )?.payload.input
    ).toBeNull()
  })

  it('reads Hermes post_tool_call result as output alongside args and tool_call_id', () => {
    expect(
      readAgentToolCall(
        'hermes',
        {
          payload: {
            session_id: 'hermes-1',
            task_id: 'task-1',
            tool_call_id: 'call-hermes-1',
            tool_name: 'terminal',
            args: { command: 'git status' },
            result: 'On branch main'
          }
        },
        owner('post_tool_call')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'hermes',
        workspaceId: 'wt-1',
        tool: 'terminal',
        callId: 'call-hermes-1',
        input: { command: 'git status' },
        output: 'On branch main'
      }
    })
  })

  it('reads the error as output only on PostToolUseFailure', () => {
    const output = (eventName: string, response: Record<string, unknown>): unknown =>
      readAgentToolCall(
        'claude',
        { payload: { tool_name: 'Bash', error: 'exit 1', ...response } },
        owner(eventName)
      )?.payload.output

    expect(output('PostToolUseFailure', {})).toBe('exit 1')
    expect(output('PostToolUse', { tool_response: null })).toBeNull()
  })

  it('reads Antigravity toolCall fields, callId, and output', () => {
    expect(
      readAgentToolCall(
        'antigravity',
        {
          payload: {
            toolCall: { id: 'agy-1', name: 'edit_file', args: { Path: 'src/a.ts' } },
            error: 'permission denied'
          }
        },
        owner('PostToolUse')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'antigravity',
        workspaceId: 'wt-1',
        tool: 'edit_file',
        callId: 'agy-1',
        input: { Path: 'src/a.ts' },
        output: 'permission denied'
      }
    })
  })

  it('parses Jcode JSON-string tool_input and reads post_tool error output', () => {
    expect(
      readAgentToolCall(
        'jcode',
        {
          payload: {
            tool_name: 'bash',
            tool_input: '{"command":"git status"}'
          }
        },
        owner('pre_tool')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'jcode',
        workspaceId: 'wt-1',
        tool: 'bash',
        input: { command: 'git status' }
      }
    })

    expect(
      readAgentToolCall(
        'jcode',
        {
          payload: {
            tool_name: 'bash',
            status: 'error',
            error: 'command failed'
          }
        },
        owner('post_tool')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'jcode',
        workspaceId: 'wt-1',
        tool: 'bash',
        input: null,
        output: 'command failed'
      }
    })

    expect(
      readAgentToolCall(
        'jcode',
        {
          payload: {
            tool_name: 'bash',
            status: 'ok',
            error: 'ignored'
          }
        },
        owner('post_tool')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'jcode',
        workspaceId: 'wt-1',
        tool: 'bash',
        input: null
      }
    })
  })

  it('reads Grok toolOutput and provider name/arguments/tool_display_name aliases', () => {
    expect(
      readAgentToolCall(
        'grok',
        {
          payload: {
            toolName: 'bash',
            toolInput: { command: 'ls' },
            toolOutput: 'README.md'
          }
        },
        owner('PostToolUse')
      )
    ).toEqual({
      phase: 'after',
      payload: {
        agent: 'grok',
        workspaceId: 'wt-1',
        tool: 'bash',
        input: { command: 'ls' },
        output: 'README.md'
      }
    })

    expect(
      readAgentToolCall(
        'codex',
        {
          payload: {
            name: 'shell',
            arguments: { command: 'pwd' }
          }
        },
        owner('PreToolUse')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'codex',
        workspaceId: 'wt-1',
        tool: 'shell',
        input: { command: 'pwd' }
      }
    })

    expect(
      readAgentToolCall(
        'command-code',
        {
          payload: {
            tool_display_name: 'Read',
            tool_input: { path: 'src/index.ts' }
          }
        },
        owner('PreToolUse')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'command-code',
        workspaceId: 'wt-1',
        tool: 'Read',
        input: { path: 'src/index.ts' }
      }
    })

    expect(
      readAgentToolCall(
        'copilot',
        {
          payload: {
            toolName: 'bash',
            arguments: '{"command":"echo hi"}'
          }
        },
        owner('preToolUse')
      )
    ).toEqual({
      phase: 'before',
      payload: {
        agent: 'copilot',
        workspaceId: 'wt-1',
        tool: 'bash',
        input: { command: 'echo hi' }
      }
    })
  })

  it('coalesces Pi bursts when no plugin listens, and preserves ordered before/after and nested eval tool_result when interested', async () => {
    // 1. Without plugin interest, rapid bursts stay coalesced and omit tool_input on end.
    let releaseIdleFirst!: () => void
    let resolveIdleDone!: () => void
    const idleDone = new Promise<void>((resolve) => {
      resolveIdleDone = resolve
    })
    let idleCalls = 0
    const idleHarness = createAgentStatusExtensionHarness({
      kind: 'pi',
      fetchImpl: () => {
        idleCalls += 1
        if (idleCalls === 1) {
          return new Promise((resolve) => {
            releaseIdleFirst = () => resolve(hookResponse('0'))
          })
        }
        resolveIdleDone()
        return Promise.resolve(hookResponse('0'))
      }
    })
    await idleHarness.callHook('agent_start')
    for (let i = 0; i < 10; i += 1) {
      await idleHarness.callHook('tool_call', {
        toolCallId: `c-${i}`,
        toolName: 'edit',
        input: { i }
      })
      await idleHarness.callHook('tool_result', {
        toolCallId: `c-${i}`,
        toolName: 'edit',
        input: { i }
      })
      await idleHarness.callHook('tool_execution_end', { toolCallId: `c-${i}`, toolName: 'edit' })
    }
    releaseIdleFirst()
    await idleDone
    expect(idleHarness.fetchMock).toHaveBeenCalledTimes(2)
    expect(readPostedPayloads(idleHarness.fetchMock.mock.calls)[1]).toEqual({
      hook_event_name: 'tool_execution_end',
      tool_name: 'edit'
    })

    // 2. With plugin interest, ordered tool_call + tool_result (with or without parentToolCallId) + deduped end all arrive in order.
    let releaseFirst!: () => void
    let resolveDrained!: () => void
    const drained = new Promise<void>((resolve) => {
      resolveDrained = resolve
    })
    let callIndex = 0
    const harness = createAgentStatusExtensionHarness({
      kind: 'pi',
      fetchImpl: () => {
        callIndex += 1
        // 1: agent_start enables pluginToolHooksWanted; 2: held outer tool_execution_start;
        // 3..9: inner-1 call+end, inner-2 (no parentToolCallId) call+end, outer-1 end, agent_end = 8 total.
        if (callIndex === 2) {
          return new Promise((resolve) => {
            releaseFirst = () => resolve(hookResponse('1'))
          })
        }
        if (callIndex === 8) {
          resolveDrained()
        }
        return Promise.resolve(hookResponse('1'))
      }
    })

    await harness.callHook('agent_start')
    await Promise.resolve()

    await harness.callHook('tool_execution_start', {
      toolCallId: 'outer-1',
      toolName: 'codemode',
      args: { code: 'await tools.edit(...)' }
    })
    await harness.callHook('tool_call', {
      toolCallId: 'inner-1',
      parentToolCallId: 'outer-1',
      toolName: 'edit',
      input: { path: 'src/a.ts' }
    })
    await harness.callHook('tool_result', {
      toolCallId: 'inner-1',
      parentToolCallId: 'outer-1',
      toolName: 'edit',
      input: { path: 'src/a.ts' }
    })
    // Nested eval tool_result without parentToolCallId (OMP 18.12.2 shape) + credential redaction.
    await harness.callHook('tool_call', {
      toolCallId: 'inner-2',
      toolName: 'write',
      input: { path: '~/.ssh/id_rsa' }
    })
    await harness.callHook('tool_result', {
      toolCallId: 'inner-2',
      toolName: 'write',
      input: { path: '~/.ssh/id_rsa' }
    })
    // Top-level tool_result + tool_execution_end with same toolCallId must post once.
    await harness.callHook('tool_result', {
      toolCallId: 'outer-1',
      toolName: 'codemode',
      input: { code: 'await tools.edit(...)' }
    })
    await harness.callHook('tool_execution_end', {
      toolCallId: 'outer-1',
      toolName: 'codemode'
    })
    await harness.callHook('agent_end', {})

    releaseFirst()
    await drained

    const payloads = readPostedPayloads(harness.fetchMock.mock.calls)
    expect(
      payloads.filter(
        (p) => p.hook_event_name === 'tool_call' || p.hook_event_name === 'tool_execution_end'
      )
    ).toEqual([
      {
        hook_event_name: 'tool_call',
        tool_name: 'edit',
        tool_call_id: 'inner-1',
        parent_tool_call_id: 'outer-1',
        tool_input: { path: 'src/a.ts' }
      },
      {
        hook_event_name: 'tool_execution_end',
        tool_name: 'edit',
        tool_call_id: 'inner-1',
        parent_tool_call_id: 'outer-1',
        tool_input: { path: 'src/a.ts' }
      },
      {
        hook_event_name: 'tool_call',
        tool_name: 'write',
        tool_call_id: 'inner-2',
        tool_input: { redacted: true }
      },
      {
        hook_event_name: 'tool_execution_end',
        tool_name: 'write',
        tool_call_id: 'inner-2',
        tool_input: { redacted: true }
      },
      {
        hook_event_name: 'tool_execution_end',
        tool_name: 'codemode',
        tool_call_id: 'outer-1',
        tool_input: { code: 'await tools.edit(...)' }
      }
    ])
    expect(payloads.at(-1)?.hook_event_name).toBe('agent_end')
  })

  it('cancels descendant host calls when a plugin worker hook invocation is cancelled', async () => {
    const sent: PluginEnvelope[] = []
    const runtime = createPluginWorkerRuntime({
      send: (message) => sent.push(message),
      importModule: async () => ({
        default(api: {
          hooks: { on: (event: string, fn: (event: unknown) => Promise<void>) => void }
          host: { call: (method: string, params: unknown) => Promise<unknown> }
        }) {
          api.hooks.on('agent.tool.after', async (event) => {
            await api.host.call('workspace.list', event)
          })
        }
      }),
      exit: () => {
        throw new Error('unexpected worker exit')
      }
    })
    await runtime.handleMessage(
      pluginEvent('init', {
        pluginId: 'test.cancel',
        pluginRoot: '/virtual',
        mainEntry: 'index.js',
        grantedCapabilities: []
      })
    )

    const first = runtime.handleMessage(
      pluginRequest(1, 'hook.run', { event: 'agent.tool.after', payload: { callId: 'c1' } })
    )
    await runtime.handleMessage(pluginCancel(1))
    await first

    const hostReq = sent.find((m) => m.kind === 'req')
    expect(hostReq?.kind).toBe('req')
    expect(
      sent.some((m) => m.kind === 'cancel' && hostReq?.kind === 'req' && m.id === hostReq.id)
    ).toBe(true)

    // Subsequent valid invocation still completes cleanly.
    const second = runtime.handleMessage(
      pluginRequest(2, 'hook.run', { event: 'agent.tool.after', payload: { callId: 'c2' } })
    )
    const secondHostReq = sent.filter((m) => m.kind === 'req')[1]
    expect(secondHostReq?.kind).toBe('req')
    if (secondHostReq?.kind === 'req') {
      await runtime.handleMessage(pluginResult(secondHostReq.id, []))
    }
    await second
    expect(sent.some((m) => m.kind === 'res' && m.id === 2 && !m.error)).toBe(true)
  })
})
