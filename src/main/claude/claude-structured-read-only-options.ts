// A read-only Claude session (a bot's look-around or tidy-up): every tool call is decided by Orca.
import type { HookCallback, Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import {
  LOOK_AROUND_DISALLOWED_TOOLS,
  lookAroundToolDecision,
  type ReadOnlySessionMode,
  REPLY_ONLY_REFUSAL
} from '../bots/bot-look-around-policy'

const READ_ONLY_ASK_REFUSAL =
  'This call needs a confirmation that no one can give in this run. Carry on without it, and do not retry it outside the sandbox.'

/** Claude still asks past the hook's allow (an unsandboxed retry, a safety check on a network
 *  path). A read-only run has no one to answer, and the model controls what raises those asks
 *  (`dangerouslyDisableSandbox`, the paths it reads), so every ask is refused, never approved. */
export function claudeReadOnlyAskRefusal(mode: ReadOnlySessionMode): string {
  return mode === 'look-around' ? READ_ONLY_ASK_REFUSAL : REPLY_ONLY_REFUSAL
}

/** An SDK hook beats the user's allow rules and full access, and covers MCP tools. */
function preToolUse(mode: ReadOnlySessionMode): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') {
      return {}
    }
    const answer =
      mode === 'look-around'
        ? lookAroundToolDecision(input.tool_name, input.tool_input)
        : { decision: 'deny' as const, reason: REPLY_ONLY_REFUSAL }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: answer.decision,
        ...(answer.decision === 'deny' ? { permissionDecisionReason: answer.reason } : {})
      }
    }
  }
}

/** Claude adds the resource tools with any server that has resources, past an empty `tools`. */
const MANAGED_MCP_DISALLOWED_TOOLS = [
  'mcp__*',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
  'ReadMcpResourceDirTool'
]

export type ClaudeReadOnlyOptions = Pick<
  ClaudeAgentSdkOptions,
  | 'hooks'
  | 'disallowedTools'
  | 'tools'
  | 'strictMcpConfig'
  | 'settings'
  | 'persistSession'
  | 'settingSources'
  | 'verbatimPrompts'
  | 'skills'
  | 'plugins'
  | 'additionalDirectories'
>

/** Only external A2A saves a transcript. Reply-only runs get no built-in tools,
 *  no MCP servers from any config, and none of the hooks the user's settings or plugins configure.
 *  Claude refuses strict MCP while an enterprise managed-mcp.json exists, so then its servers load
 *  but their tools are denied. */
export function claudeReadOnlyOptions(
  mode: ReadOnlySessionMode = 'look-around',
  { managedMcp = false }: { managedMcp?: boolean } = {}
): ClaudeReadOnlyOptions {
  const guarded = {
    hooks: { PreToolUse: [{ hooks: [preToolUse(mode)] }] },
    disallowedTools: [...LOOK_AROUND_DISALLOWED_TOOLS],
    persistSession: false
  }
  return mode === 'look-around'
    ? guarded
    : {
        ...guarded,
        ...(mode === 'reply-only' && managedMcp
          ? { disallowedTools: [...guarded.disallowedTools, ...MANAGED_MCP_DISALLOWED_TOOLS] }
          : { strictMcpConfig: true }),
        tools: [],
        settings: {
          disableAllHooks: true,
          ...(mode === 'external-a2a'
            ? { autoMemoryEnabled: false, disableClaudeAiConnectors: true }
            : {})
        },
        ...(mode === 'external-a2a'
          ? {
              persistSession: true,
              settingSources: [],
              verbatimPrompts: true,
              skills: [],
              plugins: [],
              additionalDirectories: []
            }
          : {})
      }
}
