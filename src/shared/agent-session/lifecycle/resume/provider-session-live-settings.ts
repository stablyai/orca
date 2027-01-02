import { readAgentEffortLevel } from '../../../agent-launch/choices/agent-effort-level'

// Why a shape, not Claude's mode list: a mode a newer Claude adds must still round-trip.
const CLAUDE_PERMISSION_MODE = /^[A-Za-z]{1,32}$/
export const MAX_PROVIDER_SESSION_MODEL_LENGTH = 256
// Claude names a long-context window by suffix, e.g. `claude-opus-4-6[1m]`.
export const PROVIDER_SESSION_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*(?:\[1m\])?$/
const ANTIGRAVITY_PLACEHOLDER_MODEL = /^MODEL_PLACEHOLDER_[A-Za-z0-9_]+$/

function readClaudePermissionMode(value: unknown): string | undefined {
  return typeof value === 'string' && CLAUDE_PERMISSION_MODE.test(value) ? value : undefined
}

export function normalizeProviderSessionLiveSettings(record: Record<string, unknown>): {
  model?: string
  effort?: string
  permissionMode?: string
} {
  const model = normalizeProviderSessionModel(record.model)
  const effort = readAgentEffortLevel(record.effort)
  const permissionMode = readClaudePermissionMode(record.permissionMode)
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
}

export function normalizeProviderSessionModel(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_PROVIDER_SESSION_MODEL_LENGTH ||
    !PROVIDER_SESSION_MODEL.test(trimmed) ||
    ANTIGRAVITY_PLACEHOLDER_MODEL.test(trimmed)
  ) {
    return undefined
  }
  return trimmed
}

/** Antigravity hooks report the concrete leveled model id (e.g. `gemini-helium-low`) in `modelName`. */
export function readAntigravityLiveModel(p: Record<string, unknown>, prev?: string) {
  for (const key of ['model', 'modelId', 'model_id', 'modelName'] as const) {
    const normalized = normalizeProviderSessionModel(p[key])
    if (normalized) {
      return normalized
    }
  }
  return prev
}

const isSubagent = (p: Record<string, unknown>) =>
  typeof p.agent_id === 'string' && p.agent_id.trim().length > 0

const isFreshStart = (p: Record<string, unknown>) =>
  p.hook_event_name === 'SessionStart' && (p.source === 'startup' || p.source === 'resume')

// `sdk` is a switch from Remote Control or an IDE; `auto` and `resume` are Claude's own.
const CLAUDE_CHOICE_SOURCES: readonly unknown[] = ['command', 'picker', 'sdk']

/** The model a person picked, as they named it: `to_model` resolves `opusplan` to one of its models. */
export function readClaudeChosenModel(p: Record<string, unknown>): string | undefined {
  if (
    p.hook_event_name !== 'PostModelSwitch' ||
    isSubagent(p) ||
    !CLAUDE_CHOICE_SOURCES.includes(p.source)
  ) {
    return undefined
  }
  // Claude sends null for its Default choice, which another account may resolve differently.
  const requested = p.requested_model === null ? 'default' : p.requested_model
  return normalizeProviderSessionModel(requested) ?? normalizeProviderSessionModel(p.to_model)
}

/** Claude 2.1.133+ reports `effort.level` on tool/Stop hooks only; skip subagents. */
function readClaudeLiveEffort(p: Record<string, unknown>, prev?: string) {
  const e = !isSubagent(p) && typeof p.effort === 'object' && p.effort ? p.effort : null
  return (e && 'level' in e ? readAgentEffortLevel(e.level) : undefined) ?? prev
}

/** The mode a conversation keeps while its new process has reported none: a stale bypass could grant
 *  full access to a retyped resume, a stale prompts-on mode can only keep prompts on. */
export function promptsOnMode(mode: string | undefined): string | undefined {
  return mode === 'bypassPermissions' ? undefined : mode
}

/** Claude omits permission mode on SessionStart; a subagent's is its own. */
function readClaudeLivePermissionMode(p: Record<string, unknown>, prev?: string) {
  if (isSubagent(p)) {
    return prev
  }
  return (
    readClaudePermissionMode(p.permission_mode) ?? (isFreshStart(p) ? promptsOnMode(prev) : prev)
  )
}

export function readHookLiveProviderSettings(
  source: string,
  hookPayload: Record<string, unknown>,
  continued: { model?: string; effort?: string; permissionMode?: string } | undefined
): { model?: string; effort?: string; permissionMode?: string } {
  if (source === 'antigravity') {
    const model = readAntigravityLiveModel(hookPayload, continued?.model)
    return model ? { model } : {}
  }
  if (source === 'claude') {
    const effort = readClaudeLiveEffort(hookPayload, continued?.effort)
    const permissionMode = readClaudeLivePermissionMode(hookPayload, continued?.permissionMode)
    // A new process starts on its own command's model.
    const model =
      readClaudeChosenModel(hookPayload) ??
      (isFreshStart(hookPayload) ? undefined : continued?.model)
    return {
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(permissionMode ? { permissionMode } : {})
    }
  }
  if (source === 'muse') {
    // Muse's hooks never name the effort; its session log does.
    return continued?.effort ? { effort: continued.effort } : {}
  }
  return {}
}
