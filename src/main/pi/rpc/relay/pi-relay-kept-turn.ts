import { providerTimelineTurnKeyPart } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { PiRpcSessionDeps } from '../rpc-session-contracts'
import type { PiRpcTurns } from '../rpc-turns'
import type { PiRelayedRun } from './pi-relay-launch'

/** Pi's own run key from the journal's spelling of its turn id; null for host turns (`/compact`)
 *  and ids too long to have been kept whole. */
function keptRunTurn(turnId: string): string | null {
  const part = providerTimelineTurnKeyPart(turnId)
  if (part === null || part.includes('#')) {
    return null
  }
  try {
    const turn = decodeURIComponent(part)
    return turn.startsWith('run:') ? turn : null
  } catch {
    return null
  }
}

/**
 * After a kept agent's chat opened: the run the earlier app left open carries on under its saved
 * turn, then the output held since the last ack is let through in order.
 */
export async function carryOnKeptPi(
  session: { input: { identity: { sessionId: string } }; turns: PiRpcTurns },
  relayed: PiRelayedRun,
  deps: Pick<PiRpcSessionDeps, 'keptWork'>
): Promise<void> {
  if (!relayed.relayed.reattached) {
    return
  }
  const work = await deps.keptWork?.(session.input.identity.sessionId).catch(() => null)
  const turn = work?.turnId ? keptRunTurn(work.turnId) : null
  if (turn) {
    session.turns.adopt(turn, Date.now())
  }
  relayed.releaseOutput()
  // The earlier app may have saved the run's last output but not its end: once Pi is idle, it ends.
  if (turn) {
    session.turns.commandCompleted()
  }
}
