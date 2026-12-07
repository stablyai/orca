// A read-only Claude session (a bot's look-around or tidy-up): every tool call is decided by Orca.
import type { HookCallback, Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import {
  LOOK_AROUND_DISALLOWED_TOOLS,
  readOnlyToolDecision,
  type ReadOnlySessionMode,
  REPLY_ONLY_REFUSAL
} from '../bots/bot-look-around-policy'

const READ_ONLY_ASK_REFUSAL =
  'This call needs a confirmation that no one can give in this run. Carry on without it, and do not retry it outside the sandbox.'

const WORKER_READONLY_ASK_REFUSAL =
  'This worker is running in --readonly mode and cannot prompt for confirmation. Carry on with read-only tools and report with worker_done.'

/** Claude still asks past the hook's allow (an unsandboxed retry, a safety check on a network
 *  path). A read-only run has no one to answer, and the model controls what raises those asks
 *  (`dangerouslyDisableSandbox`, the paths it reads), so every ask is refused, never approved. */
export function claudeReadOnlyAskRefusal(mode: ReadOnlySessionMode): string {
  if (mode === 'look-around') {
    return READ_ONLY_ASK_REFUSAL
  }
  return mode === 'worker-readonly' ? WORKER_READONLY_ASK_REFUSAL : REPLY_ONLY_REFUSAL
}

/** An SDK hook beats the user's allow rules and full access, and covers MCP tools. */
function preToolUse(mode: ReadOnlySessionMode): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') {
      return {}
    }
    const answer = readOnlyToolDecision(mode, input.tool_name, input.tool_input)
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: answer.decision,
        ...(answer.decision === 'deny' ? { permissionDecisionReason: answer.reason } : {})
      }
    }
  }
}

export const claudeReadOnlyPreToolUse: HookCallback = preToolUse('look-around')

export type ClaudeReadOnlyOptions = Pick<
  ClaudeAgentSdkOptions,
  'hooks' | 'disallowedTools' | 'tools' | 'strictMcpConfig' | 'settings' | 'persistSession'
>

/** A reply-only run also gets no built-in tools, no MCP servers from any config, none of the
 *  hooks the user's settings or plugins configure, and no saved transcript on disk. */
export function claudeReadOnlyOptions(
  mode: ReadOnlySessionMode = 'look-around'
): ClaudeReadOnlyOptions {
  const guarded = {
    hooks: { PreToolUse: [{ hooks: [preToolUse(mode)] }] },
    disallowedTools: [...LOOK_AROUND_DISALLOWED_TOOLS]
  }
  return mode === 'look-around' || mode === 'worker-readonly'
    ? guarded
    : {
        ...guarded,
        tools: [],
        strictMcpConfig: true,
        settings: { disableAllHooks: true },
        persistSession: false
      }
}
