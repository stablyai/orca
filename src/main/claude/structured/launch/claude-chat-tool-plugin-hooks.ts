import type {
  HookCallback,
  HookJSONOutput,
  Options as ClaudeAgentSdkOptions
} from '@anthropic-ai/claude-agent-sdk'
import type { PluginHookPayload } from '../../../../shared/plugins/events/plugin-hook-payloads'
import {
  AGENT_TOOL_DECISION_BUDGET_MS,
  decideAgentToolBefore
} from '../../../agent-hooks/tool-events/agent-tool-plugin-hooks'
import { notifyPluginHook, pluginHookWanted } from '../../../plugins/hooks/plugin-hook-dispatch'

export type ClaudeChatToolHookOwner = {
  /** The chat's Orca session id. */
  chatId: string
  /** The chat's workspace, as `workspace.list` names it. */
  workspaceId: string | null
}

const PASS: HookJSONOutput = {}
// Why: Claude waits for our answer only this long; Orca's own budget ends first.
const CLAUDE_HOOK_TIMEOUT_SECONDS = Math.ceil(AGENT_TOOL_DECISION_BUDGET_MS / 1_000) + 2

function call(
  owner: ClaudeChatToolHookOwner,
  input: { tool_name?: unknown; tool_input?: unknown; tool_use_id?: unknown }
): PluginHookPayload<'agent.tool.before'> | null {
  const tool = typeof input.tool_name === 'string' ? input.tool_name.slice(0, 256) : ''
  if (!tool) {
    return null
  }
  const callId =
    typeof input.tool_use_id === 'string' && input.tool_use_id
      ? input.tool_use_id.slice(0, 256)
      : undefined
  return {
    agent: 'claude',
    workspaceId: owner.workspaceId,
    chatId: owner.chatId,
    tool,
    input: input.tool_input ?? null,
    ...(callId ? { callId } : {})
  }
}

/**
 * Plugins' `agent.tool.before`/`.after` for a Claude chat, as Claude Code's own hooks. They run on
 * every tool call, Full access included, and answer at once when no plugin listens. Always the
 * same shape: a kept agent maps its callbacks back by position when Orca reattaches.
 */
export function claudeChatToolPluginHooks(
  owner: ClaudeChatToolHookOwner,
  guards: readonly HookCallback[] = []
): NonNullable<ClaudeAgentSdkOptions['hooks']> {
  const before: HookCallback = async (input, toolUseId, options) => {
    if (input.hook_event_name !== 'PreToolUse' || !pluginHookWanted('agent.tool.before')) {
      return PASS
    }
    const payload = call(owner, input)
    const decision = payload ? await decideAgentToolBefore(payload) : null
    if (!decision) {
      return PASS
    }
    if (decision.kind === 'input') {
      // Claude shows every hook the original input only, so the guards haven't seen this one.
      for (const guard of guards) {
        const answer = await guard({ ...input, tool_input: decision.input }, toolUseId, options)
        if (
          'hookSpecificOutput' in answer &&
          answer.hookSpecificOutput?.hookEventName === 'PreToolUse' &&
          answer.hookSpecificOutput.permissionDecision === 'deny'
        ) {
          return answer
        }
      }
    }
    // A changed input still goes through the person's usual approval, as in a terminal.
    return {
      hookSpecificOutput:
        decision.kind === 'deny'
          ? {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: decision.reason
            }
          : { hookEventName: 'PreToolUse', updatedInput: decision.input }
    }
  }
  const after: HookCallback = (input) => {
    if (
      (input.hook_event_name === 'PostToolUse' || input.hook_event_name === 'PostToolUseFailure') &&
      pluginHookWanted('agent.tool.after')
    ) {
      const payload = call(owner, input)
      const output = input.hook_event_name === 'PostToolUse' ? input.tool_response : input.error
      if (payload) {
        notifyPluginHook('agent.tool.after', {
          ...payload,
          ...(output !== undefined ? { output } : {})
        })
      }
    }
    return Promise.resolve(PASS)
  }
  return {
    PreToolUse: [{ hooks: [before], timeout: CLAUDE_HOOK_TIMEOUT_SECONDS }],
    PostToolUse: [{ hooks: [after] }],
    PostToolUseFailure: [{ hooks: [after] }]
  }
}

type ClaudeHooks = NonNullable<ClaudeAgentSdkOptions['hooks']>

/** Adds the plugin hooks after the launch's own (a read-only bot's guard): Claude runs every
 *  matcher and a deny from either wins, also for an input a plugin changed. Own hooks keep their positions for kept-agent reattach. */
export function withChatToolPluginHooks(
  own: ClaudeHooks | undefined,
  owner: ClaudeChatToolHookOwner
): ClaudeHooks {
  const guards = (own?.PreToolUse ?? []).flatMap((matcher) => matcher.hooks)
  const plugin = claudeChatToolPluginHooks(owner, guards)
  const join = (event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure') => [
    ...(own?.[event] ?? []),
    ...(plugin[event] ?? [])
  ]
  return {
    ...own,
    PreToolUse: join('PreToolUse'),
    PostToolUse: join('PostToolUse'),
    PostToolUseFailure: join('PostToolUseFailure')
  }
}
