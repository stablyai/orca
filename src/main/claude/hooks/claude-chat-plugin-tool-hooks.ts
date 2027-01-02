// Claude Code chats run under the Agent SDK, whose child env carries no pane identity, so the
// managed PreToolUse script exits before posting. Orca answers the plugin hook in-process instead,
// through the same SDK hook mechanism read-only chats already use to decide tool calls.
import type { HookCallback, Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import { claudePreToolUsePluginDecision } from '../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { pluginHookWanted } from '../../plugins/hooks/plugin-hook-dispatch'
import {
  lookAroundToolDecision,
  REPLY_ONLY_REFUSAL,
  type ReadOnlySessionMode
} from '../../bots/bot-look-around-policy'

type ClaudeHooks = NonNullable<ClaudeAgentSdkOptions['hooks']>

/** A chat's tool call is reported as `agent: 'claude'`; it has no terminal to name. */
function chatPreToolUse(
  workspaceId: string | null,
  readOnly: ReadOnlySessionMode | null
): HookCallback {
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
    if (!decision) {
      return {}
    }
    // A read-only guard's allow covers only the original input, so a replacement a plugin supplies
    // must pass the same decision or be denied here.
    if ('updatedInput' in decision && readOnly) {
      const answer =
        readOnly === 'look-around'
          ? lookAroundToolDecision(tool, decision.updatedInput)
          : { decision: 'deny' as const, reason: REPLY_ONLY_REFUSAL }
      if (answer.decision === 'deny') {
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: answer.reason
          }
        }
      }
    }
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }
  }
}

/** Adds the plugin `agent.tool.before` guard to a chat's SDK hooks, keeping any hook the chat
 *  already has (a read-only run's own PreToolUse guard). */
export function withClaudeChatPluginToolHooks(
  hooks: ClaudeAgentSdkOptions['hooks'] | undefined,
  workspaceId: string | null,
  readOnly: ReadOnlySessionMode | null
): ClaudeHooks {
  return {
    ...hooks,
    PreToolUse: [...(hooks?.PreToolUse ?? []), { hooks: [chatPreToolUse(workspaceId, readOnly)] }]
  }
}
