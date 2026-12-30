import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { PLUGIN_HOOK_SPECS } from '../../../shared/plugins/events/plugin-hook-payloads'
import {
  notifyPluginHook,
  PluginHookDeniedError,
  pluginHookWanted,
  runPluginHook
} from '../../plugins/hooks/plugin-hook-dispatch'
import { readAgentToolCall, type AgentToolCallOwner } from './agent-tool-call-reader'

/** Sent by hook scripts that print Orca's answer as an agent's PreToolUse decision. */
export const AGENT_TOOL_DECISION_HEADER = 'x-orca-hook-decision'
export const CLAUDE_PRE_TOOL_USE_DECISION = 'claude-pre-tool-use-v1'
export const CODEX_PRE_TOOL_USE_DECISION = 'codex-pre-tool-use-v1'
// Why 6 s: the script waits 8 s at most, so Orca answers (or passes) before it gives up.
const DECISION_BUDGET_MS = 6_000
const CODEX_REWRITE_ELIGIBLE_TOOL = 'Bash'
const CODEX_REWRITE_MAX_BYTES = 64 * 1024
const CODEX_REWRITE_MAX_DEPTH = 16
const FORBIDDEN_REWRITE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

type PreToolUseDecisionMode = 'claude' | 'codex'
type SanitizedJsonResult = { ok: true; value: unknown } | { ok: false }

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function sanitizeCodexJsonObject(
  value: Record<string, unknown>,
  depth: number
): SanitizedJsonResult {
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return { ok: false }
  }
  const entries: [string, unknown][] = []
  for (const key of Object.getOwnPropertyNames(value)) {
    if (
      FORBIDDEN_REWRITE_KEYS.has(key) ||
      !Object.prototype.propertyIsEnumerable.call(value, key)
    ) {
      return { ok: false }
    }
    const raw = value[key]
    if (raw === undefined) {
      continue
    }
    const clean = sanitizeCodexJsonValue(raw, depth + 1)
    if (!clean.ok) {
      return clean
    }
    entries.push([key, clean.value])
  }
  return { ok: true, value: Object.fromEntries(entries) }
}

function sanitizeCodexJsonValue(value: unknown, depth: number): SanitizedJsonResult {
  if (depth > CODEX_REWRITE_MAX_DEPTH) {
    return { ok: false }
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return { ok: true, value }
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? { ok: true, value } : { ok: false }
  }
  if (Array.isArray(value)) {
    const next: unknown[] = []
    for (const item of value) {
      const clean = sanitizeCodexJsonValue(item, depth + 1)
      if (!clean.ok) {
        return clean
      }
      next.push(clean.value)
    }
    return { ok: true, value: next }
  }
  return isPlainObject(value) ? sanitizeCodexJsonObject(value, depth) : { ok: false }
}

function preToolUseDecision(fields: Record<string, unknown>): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } })
}

function resolvePreToolUseDecisionMode(
  source: AgentHookSource,
  headers: IncomingHttpHeaders
): PreToolUseDecisionMode | null {
  const decisionHeader = headers[AGENT_TOOL_DECISION_HEADER]
  if (source === 'claude' && decisionHeader === CLAUDE_PRE_TOOL_USE_DECISION) {
    return 'claude'
  }
  if (source === 'codex' && decisionHeader === CODEX_PRE_TOOL_USE_DECISION) {
    return 'codex'
  }
  return null
}

function formatCodexCommandRewrite(
  tool: string,
  originalInput: unknown,
  decidedInput: unknown
): string | null {
  // Gate strictly to Codex Bash calls so MCP tools with a command field and apply_patch keep normal approval.
  if (
    tool !== CODEX_REWRITE_ELIGIBLE_TOOL ||
    !isPlainObject(originalInput) ||
    typeof originalInput.command !== 'string'
  ) {
    return null
  }
  if (!isPlainObject(decidedInput)) {
    return null
  }
  const sanitized = sanitizeCodexJsonObject(decidedInput, 0)
  if (!sanitized.ok || !isPlainObject(sanitized.value)) {
    return null
  }
  const rewrittenCommand = sanitized.value.command
  if (
    typeof rewrittenCommand !== 'string' ||
    rewrittenCommand.trim().length === 0 ||
    rewrittenCommand.includes('\0') ||
    rewrittenCommand === originalInput.command
  ) {
    return null
  }
  // Codex requires permissionDecision: "allow" alongside updatedInput for PreToolUse rewrites.
  const answer = preToolUseDecision({
    permissionDecision: 'allow',
    updatedInput: sanitized.value
  })
  return Buffer.byteLength(answer, 'utf8') <= CODEX_REWRITE_MAX_BYTES ? answer : null
}

function formatPreToolUseAnswer(
  mode: PreToolUseDecisionMode,
  tool: string,
  originalInput: unknown,
  decidedInput: unknown
): string | null {
  if (mode === 'codex') {
    return formatCodexCommandRewrite(tool, originalInput, decidedInput)
  }
  const input = record(decidedInput)
  // Claude Code takes only an object; any other change is left out.
  return input && JSON.stringify(input) !== JSON.stringify(originalInput)
    ? preToolUseDecision({ updatedInput: input })
    : null
}

/**
 * Runs `agent.tool.before`/`.after` for one hook post. Returns Claude Code's PreToolUse answer
 * (`deny`, or changed input that still goes through the person's usual approval) or Codex's
 * PreToolUse command rewrite (`permissionDecision: "allow"` with `updatedInput`) when the script
 * asked for one, else null: Orca then answers 204 and the agent carries on. Fails open.
 */
export async function answerAgentToolPluginHooks(
  source: AgentHookSource,
  body: unknown,
  headers: IncomingHttpHeaders,
  owner: AgentToolCallOwner
): Promise<string | null> {
  const wantsBefore = pluginHookWanted('agent.tool.before')
  if (!wantsBefore && !pluginHookWanted('agent.tool.after')) {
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
  const decisionMode = resolvePreToolUseDecisionMode(source, headers)
  if (!wantsBefore || !decisionMode) {
    notifyPluginHook('agent.tool.before', call.payload)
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
    return decided
      ? formatPreToolUseAnswer(decisionMode, call.payload.tool, call.payload.input, decided.input)
      : null
  } catch (error) {
    // Deny handling for Codex stays scoped to #57404; never turn a denial into an allow rewrite.
    return decisionMode === 'claude' && error instanceof PluginHookDeniedError
      ? preToolUseDecision({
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
  // The usual case: no plugin listens, so answer at once without reading the call.
  const wantsToolHooks =
    pluginHookWanted('agent.tool.before') || pluginHookWanted('agent.tool.after')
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
