import { readAgentEffortLevel } from '../../../agent-launch/choices/agent-effort-level'

// Why a shape, not Claude's mode list: a mode a newer Claude adds must still round-trip.
const CLAUDE_PERMISSION_MODE = /^[A-Za-z]{1,32}$/
export const MAX_PROVIDER_SESSION_MODEL_LENGTH = 256
export const PROVIDER_SESSION_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/
const ANTIGRAVITY_PLACEHOLDER_MODEL = /^MODEL_PLACEHOLDER_[A-Za-z0-9_]+$/

export function readClaudePermissionMode(value: unknown): string | undefined {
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

/** Claude 2.1.133+ reports `effort.level` on tool/Stop hooks only; skip subagents. */
export function readClaudeLiveEffort(p: Record<string, unknown>, prev?: string) {
  const e = !isSubagent(p) && typeof p.effort === 'object' && p.effort ? p.effort : null
  return (e && 'level' in e ? readAgentEffortLevel(e.level) : undefined) ?? prev
}

/** Muse carries the active reasoning effort in the LLM-call hook input's provider options. */
export function readMuseLiveEffort(p: Record<string, unknown>, prev?: string) {
  const options = typeof p.options === 'object' && p.options ? p.options : null
  const effort =
    options && 'meta.reasoning.effort' in options ? options['meta.reasoning.effort'] : undefined
  return readAgentEffortLevel(effort) ?? prev
}

/** Claude omits permission mode on SessionStart; clear on fresh start/resume and skip subagents. */
export function readClaudeLivePermissionMode(p: Record<string, unknown>, prev?: string) {
  if (isSubagent(p)) {
    return prev
  }
  const freshStart =
    p.hook_event_name === 'SessionStart' && (p.source === 'startup' || p.source === 'resume')
  return readClaudePermissionMode(p.permission_mode) ?? (freshStart ? undefined : prev)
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
    return { ...(effort ? { effort } : {}), ...(permissionMode ? { permissionMode } : {}) }
  }
  if (source === 'muse') {
    const effort = readMuseLiveEffort(hookPayload, continued?.effort)
    return effort ? { effort } : {}
  }
  return {}
}
