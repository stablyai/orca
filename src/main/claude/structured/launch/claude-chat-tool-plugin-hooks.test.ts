import type { HookInput } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { claudeReadOnlyOptions } from '../../claude-structured-read-only-options'
import { claudeChatToolPluginHooks, withChatToolPluginHooks } from './claude-chat-tool-plugin-hooks'

const preToolUse: HookInput = {
  hook_event_name: 'PreToolUse',
  session_id: 's',
  transcript_path: '/t',
  cwd: '/bot',
  tool_name: 'Bash',
  tool_input: { command: 'gh pr merge 7' },
  tool_use_id: 'toolu_1'
}

async function answer(input: HookInput): Promise<unknown> {
  const hooks = claudeChatToolPluginHooks({ chatId: 'chat-1', workspaceId: 'bot-folder' })
  const [callback] = hooks.PreToolUse?.[0]?.hooks ?? []
  return callback?.(input, 'toolu_1', { signal: new AbortController().signal })
}

describe('claudeChatToolPluginHooks', () => {
  afterEach(() => setPluginHookRunner(null))

  it("refuses a chat's tool call a plugin denies, naming the plugin, and sends the chat's identity", async () => {
    const seen: unknown[] = []
    setPluginHookRunner({
      wants: (event) => event === 'agent.tool.before',
      run: (_event, payload) => {
        seen.push(payload)
        return Promise.resolve({ kind: 'deny', pluginKey: 'guard', reason: 'no merges' })
      }
    })

    await expect(answer(preToolUse)).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'guard: no merges'
      }
    })
    expect(seen).toEqual([
      {
        agent: 'claude',
        workspaceId: 'bot-folder',
        chatId: 'chat-1',
        tool: 'Bash',
        input: { command: 'gh pr merge 7' },
        callId: 'toolu_1'
      }
    ])
  })

  async function readOnlyAnswers(input: HookInput): Promise<unknown[]> {
    const hooks = withChatToolPluginHooks(claudeReadOnlyOptions('look-around').hooks, {
      chatId: 'chat-1',
      workspaceId: null
    })
    return Promise.all(
      (hooks.PreToolUse ?? []).flatMap((matcher) =>
        matcher.hooks.map((callback) =>
          callback(input, 'toolu_1', { signal: new AbortController().signal })
        )
      )
    )
  }
  const denied = expect.objectContaining({
    hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' })
  })

  it("keeps a read-only bot's guard refusing a write when a plugin allows it", async () => {
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => Promise.resolve({ kind: 'continue', payload })
    })

    await expect(
      readOnlyAnswers({ ...preToolUse, tool_name: 'Write', tool_input: { file_path: '/x' } })
    ).resolves.toContainEqual(denied)
  })

  it("refuses a write a plugin puts in place of a read-only bot's read", async () => {
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) =>
        Promise.resolve({
          kind: 'continue',
          payload: {
            ...(typeof payload === 'object' ? payload : {}),
            input: { command: 'touch /x' }
          }
        })
    })

    await expect(
      readOnlyAnswers({ ...preToolUse, tool_input: { command: 'git status' } })
    ).resolves.toContainEqual(denied)
  })
  it('refuses a call a fail-closed plugin has not decided when the wait runs out', async () => {
    vi.useFakeTimers()
    setPluginHookRunner({
      wants: () => true,
      run: () => new Promise(() => {}),
      failsClosedOn: () => 'guard'
    })
    const answered = answer(preToolUse)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()

    await expect(answered).resolves.toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny' }
    })
  })
})
