import { readAgentEffortLevel } from '../../../agent-launch/choices/agent-effort-level'

// Why a shape, not Claude's mode list: a mode a newer Claude adds must still round-trip.
const CLAUDE_PERMISSION_MODE = /^[A-Za-z]{1,32}$/

export function readClaudePermissionMode(value: unknown): string | undefined {
  return typeof value === 'string' && CLAUDE_PERMISSION_MODE.test(value) ? value : undefined
}

const isSubagent = (p: Record<string, unknown>) =>
  typeof p.agent_id === 'string' && p.agent_id.trim().length > 0

/** Claude 2.1.133+ reports `effort.level` on tool/Stop hooks only; skip subagents. */
export function readClaudeLiveEffort(p: Record<string, unknown>, prev?: string) {
  const effort = p.effort
  const reported =
    typeof effort === 'object' && effort !== null && 'level' in effort && !isSubagent(p)
      ? readAgentEffortLevel(effort.level)
      : undefined
  return reported ?? prev
}

/** Claude omits permission mode on SessionStart; clear on fresh start/resume and skip subagents. */
export function readClaudeLivePermissionMode(p: Record<string, unknown>, prev?: string) {
  const reported = isSubagent(p) ? undefined : readClaudePermissionMode(p.permission_mode)
  const freshStart =
    p.hook_event_name === 'SessionStart' && (p.source === 'startup' || p.source === 'resume')
  return reported ?? (freshStart ? undefined : prev)
}
