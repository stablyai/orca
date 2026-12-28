// Thread goal mutations (`goal/set`, `goal/pause`, `goal/resume`, `goal/clear`) for Muse MSP.

import type { AgentSessionThreadGoalChange } from '#shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { MspConnection } from './msp-connection'
import { MspRpcError, mspErrorDataRecord } from './msp-protocol'

const GOAL_TIMEOUT_MS = 15_000

export async function changeMuseMspThreadGoal(input: {
  connection: MspConnection
  sessionId: string
  change: AgentSessionThreadGoalChange
  signal?: AbortSignal
}): Promise<{ ok: true } | { ok: false; rejected: string; goalsDisabled?: true }> {
  const { connection, sessionId, change, signal } = input
  try {
    if (change.kind === 'clear') {
      await connection.command('goal/clear', { sessionId }, { timeoutMs: GOAL_TIMEOUT_MS, signal })
      return { ok: true }
    }
    if (change.kind === 'status') {
      const method = change.status === 'paused' ? 'goal/pause' : 'goal/resume'
      await connection.command(method, { sessionId }, { timeoutMs: GOAL_TIMEOUT_MS, signal })
      return { ok: true }
    }
    // Muse MSP `goal/set` replaces any existing goal atomically without needing a prior `goal/clear`.
    await connection.command(
      'goal/set',
      { sessionId, objective: change.objective },
      { timeoutMs: GOAL_TIMEOUT_MS, signal }
    )
    return { ok: true }
  } catch (error) {
    if (error instanceof MspRpcError) {
      const data = mspErrorDataRecord(error)
      const reason = typeof data?.reason === 'string' ? data.reason : ''
      const goalsDisabled = reason.toLowerCase().includes('disabled')
      return {
        ok: false,
        rejected: error.message,
        ...(goalsDisabled ? { goalsDisabled: true as const } : {})
      }
    }
    throw error
  }
}
