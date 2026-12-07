import { readAgentEffortLevel } from '../../../agent-launch/choices/agent-effort-level'

// Why a shape, not Claude's mode list: a mode a newer Claude adds must still round-trip.
const CLAUDE_PERMISSION_MODE = /^[A-Za-z]{1,32}$/

export function readClaudePermissionMode(value: unknown): string | undefined {
  return typeof value === 'string' && CLAUDE_PERMISSION_MODE.test(value) ? value : undefined
}

function hasClaudeSubagentId(hookPayload: Record<string, unknown>): boolean {
  return typeof hookPayload.agent_id === 'string' && hookPayload.agent_id.trim().length > 0
}

/** Claude 2.1.133+ reports `effort.level` on tool and Stop hooks only, so other events keep the last one. */
export function readClaudeLiveEffort(
  hookPayload: Record<string, unknown>,
  previousEffort: string | undefined
): string | undefined {
  const effort = hookPayload.effort
  // Why skip subagents: their hooks name the parent session but report the subagent's own effort.
  const reported =
    typeof effort === 'object' &&
    effort !== null &&
    'level' in effort &&
    !hasClaudeSubagentId(hookPayload)
      ? readAgentEffortLevel(effort.level)
      : undefined
  return reported ?? previousEffort
}

/** Claude names its permission mode on prompt, tool and Stop hooks, not SessionStart, so later events of one process keep the last one. */
export function readClaudeLivePermissionMode(
  hookPayload: Record<string, unknown>,
  previousPermissionMode: string | undefined
): string | undefined {
  // Why skip subagents: their hooks name the parent session but report the subagent's own mode.
  const reported = hasClaudeSubagentId(hookPayload)
    ? undefined
    : readClaudePermissionMode(hookPayload.permission_mode)
  // A fresh process may run with other flags than the last one on this conversation.
  const freshStart =
    hookPayload.hook_event_name === 'SessionStart' &&
    (hookPayload.source === 'startup' || hookPayload.source === 'resume')
  return reported ?? (freshStart ? undefined : previousPermissionMode)
}
