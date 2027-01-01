// Claude Code chats run under the Agent SDK, whose child env carries no pane identity, so the
// managed PreToolUse script exits before posting. Orca answers the plugin hook in-process instead,
// through the same SDK hook mechanism read-only chats already use to decide tool calls.
import type { HookCallback, Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import { claudePreToolUsePluginDecision } from '../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { pluginHookWanted } from '../../plugins/hooks/plugin-hook-dispatch'

type ClaudeHooks = NonNullable<ClaudeAgentSdkOptions['hooks']>

/** A chat's tool call is reported as `agent: 'claude'`; it has no terminal to name. */
function chatPreToolUse(workspaceId: string | null): HookCallback {
  return async (input, toolUseID) => {
    if (input.hook_event_name !== 'PreToolUse' || !pluginHookWanted('agent.tool.before')) {
      return {}
    }
    const tool = input.tool_name.trim().slice(0, 256)
    if (!tool) {
      return {}
    }
    const callId = (input.tool_use_id || toolUseID || '').slice(0, 256)
    const decision = await claudePreToolUsePluginDecision({
      agent: 'claude',
      workspaceId,
      tool,
      input: input.tool_input ?? null,
      ...(callId ? { callId } : {})
    })
    return decision ? { hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } } : {}
  }
}

/** Adds the plugin `agent.tool.before` guard to a chat's SDK hooks, keeping any hook the chat
 *  already has (a read-only run's own PreToolUse guard). */
export function withClaudeChatPluginToolHooks(
  hooks: ClaudeAgentSdkOptions['hooks'] | undefined,
  workspaceId: string | null
): ClaudeHooks {
  return {
    ...hooks,
    PreToolUse: [...(hooks?.PreToolUse ?? []), { hooks: [chatPreToolUse(workspaceId)] }]
  }
}
