import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { ZcodeAppServerRequestError } from '../../app-server/zcode-app-server-errors'

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
      (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export type ZcodeGoalChangeOutcome =
  | { ok: true; target: { goal: Record<string, unknown> | null } | undefined }
  | { ok: false; rejected: string }

// Orca's goal changes onto zcode's single `session/goal` write. A `set` over an existing goal
// uses `replace` (zcode's own rewrite action); pause/resume/clear map one to one.

export async function changeZcodeThreadGoal(input: {
  connection: ZcodeAppServerConnection
  providerSessionId: string
  change: AgentSessionThreadGoalChange
  /** Existing recorded goals require set to create a new objective, never rewrite the old one. */
  replacesGoal: boolean
  timeoutMs: number | null
  signal?: AbortSignal
}): Promise<ZcodeGoalChangeOutcome> {
  const action =
    input.change.kind === 'clear'
      ? 'clear'
      : input.change.kind === 'status'
        ? input.change.status === 'active'
          ? 'resume'
          : 'pause'
        : input.replacesGoal
          ? 'replace'
          : 'set'
  try {
    throwIfSignalAborted(input.signal)
    // The write answers with the provider's own goal snapshot; journaling from it keeps the
    // provider's counters and timestamps instead of inferring state from the requested action.
    const response = await input.connection.request(
      'session/goal',
      {
        sessionId: input.providerSessionId,
        action,
        ...(input.change.kind === 'set' ? { objective: input.change.objective } : {})
      },
      { timeoutMs: input.timeoutMs, onReply: () => input.signal?.throwIfAborted() }
    )
    return { ok: true, target: readGoalTarget(response) }
  } catch (error) {
    if (error instanceof ZcodeAppServerRequestError) {
      return { ok: false, rejected: error.message }
    }
    throw error
  }
}

/** The provider's confirmed goal after a write; null means it cleared, undefined means no snapshot. */
function readGoalTarget(response: unknown): { goal: Record<string, unknown> | null } | undefined {
  const snapshot = readRecord(response)?.snapshot
  const projection = readRecord(snapshot)
  if (!projection || !('target' in projection)) {
    return undefined
  }
  if (!projection || !('target' in projection)) {
    return undefined
  }
  const target = projection.target
  if (target === null) {
    return { goal: null }
  }
  const goal = readRecord(target)
  return goal && typeof readString(goal.objective) === 'string' ? { goal } : undefined
}
