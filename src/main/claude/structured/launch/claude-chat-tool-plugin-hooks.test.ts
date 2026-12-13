import type { HookInput } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it } from 'vitest'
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

  it("keeps a read-only bot's guard refusing a write when a plugin allows it", async () => {
    setPluginHookRunner({
      wants: () => true,
      run: (_event, payload) => Promise.resolve({ kind: 'continue', payload })
    })
    const hooks = withChatToolPluginHooks(claudeReadOnlyOptions('look-around').hooks, {
      chatId: 'chat-1',
      workspaceId: null
    })
    const write: HookInput = { ...preToolUse, tool_name: 'Write', tool_input: { file_path: '/x' } }
    const answers = await Promise.all(
      (hooks.PreToolUse ?? []).flatMap((matcher) =>
        matcher.hooks.map((callback) =>
          callback(write, 'toolu_1', { signal: new AbortController().signal })
        )
      )
    )

    expect(answers).toContainEqual(
      expect.objectContaining({
        hookSpecificOutput: expect.objectContaining({ permissionDecision: 'deny' })
      })
    )
  })
})
