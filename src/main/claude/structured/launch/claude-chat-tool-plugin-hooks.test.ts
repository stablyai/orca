import type { HookInput } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { claudeChatToolPluginHooks } from './claude-chat-tool-plugin-hooks'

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

  it('lets the call through when a plugin fails', async () => {
    setPluginHookRunner({
      wants: () => true,
      run: () => Promise.reject(new Error('worker crashed'))
    })

    await expect(answer(preToolUse)).resolves.toEqual({})
  })
})
