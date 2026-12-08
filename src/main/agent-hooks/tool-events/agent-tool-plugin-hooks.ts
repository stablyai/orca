import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import {
  notifyPluginHook,
  PluginHookDeniedError,
  pluginHookWanted,
  runPluginHook
} from '../../plugins/hooks/plugin-hook-dispatch'
import {
  evaluateAgentToolFileProtection,
  isSoftFileProtectionActive
} from '../../cli-vault/agent-secret-shield-runtime'
import { readAgentToolCall, type AgentToolCallOwner } from './agent-tool-call-reader'

/** Sent by hook scripts that print Orca's answer as Claude Code's PreToolUse decision. */
export const AGENT_TOOL_DECISION_HEADER = 'x-orca-hook-decision'
export const CLAUDE_PRE_TOOL_USE_DECISION = 'claude-pre-tool-use-v1'
export const ANTIGRAVITY_PRE_TOOL_USE_DECISION = 'antigravity-pre-tool-use-v1'
// Why 6 s: the script waits 8 s at most, so Orca answers (or passes) before it gives up.
const DECISION_BUDGET_MS = 6_000

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function claudePreToolUse(fields: Record<string, unknown>): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } })
}

/**
 * Runs `agent.tool.before`/`.after` for one hook post. Returns Claude Code's PreToolUse answer
 * when the script asked for one (`deny`, or changed input that still goes through the person's
 * usual approval), else null: Orca then answers 204 and the agent carries on. Fails open.
 */
export async function answerAgentToolPluginHooks(
  source: AgentHookSource,
  body: unknown,
  headers: IncomingHttpHeaders,
  owner: AgentToolCallOwner
): Promise<string | null> {
  const wantsBefore = pluginHookWanted('agent.tool.before')
  const wantsFileProtection = isSoftFileProtectionActive()
  if (!wantsBefore && !wantsFileProtection && !pluginHookWanted('agent.tool.after')) {
    return null
  }
  const call = readAgentToolCall(source, body, owner)
  if (!call) {
    return null
  }
  if (call.phase === 'after') {
    notifyPluginHook('agent.tool.after', call.payload)
    return null
  }
  const decidesClaude =
    source === 'claude' && headers[AGENT_TOOL_DECISION_HEADER] === CLAUDE_PRE_TOOL_USE_DECISION
  const decidesAntigravity =
    source === 'antigravity' &&
    headers[AGENT_TOOL_DECISION_HEADER] === ANTIGRAVITY_PRE_TOOL_USE_DECISION
  if ((decidesClaude || decidesAntigravity) && wantsFileProtection) {
    const fileDecision = evaluateAgentToolFileProtection(
      call.payload.tool,
      call.payload.input,
      call.cwd
    )
    if (!fileDecision.allowed) {
      return decidesAntigravity
        ? JSON.stringify({ decision: 'deny', reason: fileDecision.reason })
        : claudePreToolUse({
            permissionDecision: 'deny',
            permissionDecisionReason: fileDecision.reason
          })
    }
  }
  if (!wantsBefore || !decidesClaude) {
    if (wantsBefore) {
      notifyPluginHook('agent.tool.before', call.payload)
    }
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const budget = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DECISION_BUDGET_MS)
  })
  try {
    const decided = await Promise.race([
      runPluginHook(
        'agent.tool.before',
        PLUGIN_HOOK_SPECS['agent.tool.before'].payload,
        call.payload
      ),
      budget
    ])
    const input = record(decided?.input)
    if (input && wantsFileProtection) {
      const recheck = evaluateAgentToolFileProtection(call.payload.tool, input, call.cwd)
      if (!recheck.allowed) {
        return claudePreToolUse({
          permissionDecision: 'deny',
          permissionDecisionReason: recheck.reason
        })
      }
    }
    // Claude Code takes only an object; any other change is left out.
    return input && JSON.stringify(input) !== JSON.stringify(call.payload.input)
      ? claudePreToolUse({ updatedInput: input })
      : null
  } catch (error) {
    return error instanceof PluginHookDeniedError
      ? claudePreToolUse({
          permissionDecision: 'deny',
          permissionDecisionReason: `${error.pluginKey}: ${error.reason}`
        })
      : null
  } finally {
    clearTimeout(timer)
  }
}

const TOOL_HOOKS_DISABLED_HEADERS = { 'x-orca-tool-hooks': '0' } as const
const TOOL_HOOKS_ENABLED_HEADERS = { 'x-orca-tool-hooks': '1' } as const

/**
 * Ends a hook post: 200 with the agent's decision when a plugin made one, else 204 as before.
 * `owner` is the event status ingestion accepted; null (rejected or fenced) skips plugins.
 */
export async function respondAfterAgentToolPluginHooks(
  res: ServerResponse,
  source: AgentHookSource,
  body: unknown,
  headers: IncomingHttpHeaders,
  owner: AgentToolCallOwner | null
): Promise<void> {
  // The usual case: no plugin or file-protection rule listens, so answer at once.
  const wantsToolHooks =
    pluginHookWanted('agent.tool.before') ||
    pluginHookWanted('agent.tool.after') ||
    isSoftFileProtectionActive()
  if (!owner || !wantsToolHooks) {
    res.writeHead(204, wantsToolHooks ? TOOL_HOOKS_ENABLED_HEADERS : TOOL_HOOKS_DISABLED_HEADERS)
    res.end()
    return
  }
  // Why: the body is read, so the slowloris cap must not cut off a plugin still deciding.
  res.socket?.setTimeout(0)
  const answer = await answerAgentToolPluginHooks(source, body, headers, owner)
  if (answer) {
    res.writeHead(200, {
      'x-orca-tool-hooks': '1',
      'content-type': 'application/json'
    })
    res.end(answer)
    return
  }
  res.writeHead(204, TOOL_HOOKS_ENABLED_HEADERS)
  res.end()
}
