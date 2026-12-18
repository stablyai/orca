import { setTimeout as delay } from 'node:timers/promises'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import type { ListSessionsResult } from '../../protocol/daemon-rpc-contract'
import { remainingDaemonRequestTimeoutMs } from '../../launch/daemon-request-deadline'
import { IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS } from '../../sessions/immediate-kill-reply-budget'

// Older daemons interpret every kill carrying an incarnation as immediate. Hold the spawn lock
// and the same authenticated attachment across the live check, graceful request and exit proof.
export async function stopAttachedDaemonSession(
  client: DaemonClient,
  id: string,
  incarnation: string,
  validateOwner: () => void,
  deadlineMs?: number
): Promise<void> {
  const generation = client.getAuthenticatedConnectionGeneration()
  const refusal = new TerminalSessionOwnerUnverifiedError(id)
  const checkConnection = () => {
    if (!client.isConnected() || client.getAuthenticatedConnectionGeneration() !== generation) {
      throw refusal
    }
  }
  const read = async (deadline: number | undefined) => {
    checkConnection()
    const { sessions } = await client.request<ListSessionsResult>(
      'listSessions',
      { sessionIds: [id] },
      remainingDaemonRequestTimeoutMs(deadline)
    )
    checkConnection()
    const rows = sessions.filter((session) => session.sessionId === id)
    if (rows.length > 1 || rows.some((row) => row.incarnationId !== incarnation)) {
      throw refusal
    }
    return rows[0]
  }
  try {
    validateOwner()
    const owner = await read(deadlineMs)
    if (owner?.isAlive !== true || owner.state === 'exiting') {
      throw refusal
    }
    checkConnection()
    validateOwner()
    await client.request(
      'kill',
      { sessionId: id, immediate: false },
      remainingDaemonRequestTimeoutMs(deadlineMs)
    )
    // A graceful acknowledgment can precede the shell's exit traps.
    const until = Math.min(
      deadlineMs ?? Infinity,
      Date.now() + IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS
    )
    while (Date.now() < until) {
      const row = await read(until)
      if (!row || row.isAlive === false) {
        return
      }
      await delay(100)
    }
  } catch {
    // A failed read (even "Session not found") is not proof of absence.
    throw refusal
  }
  throw refusal
}
