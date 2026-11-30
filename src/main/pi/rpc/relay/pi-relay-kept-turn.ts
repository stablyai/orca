import { providerTimelineTurnKeyPart } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { PiRpcSessionDeps } from '../rpc-session-contracts'
import type { PiRpcTurns } from '../rpc-turns'
import type { PiRelayedRun } from './pi-relay-launch'
import type { PiRpcDialogCallbacks } from '../rpc-dialog-callbacks'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'

function keptFrame(line: string | undefined): JsonlRpcRecord | null {
  try {
    const frame: unknown = line === undefined ? null : JSON.parse(line)
    return typeof frame === 'object' &&
      frame !== null &&
      'type' in frame &&
      typeof frame.type === 'string'
      ? { ...frame, type: frame.type }
      : null
  } catch {
    return null
  }
}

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
  session: {
    input: { identity: { sessionId: string } }
    turns: PiRpcTurns
    dialogs: Pick<PiRpcDialogCallbacks, 'restore'>
  },
  relayed: PiRelayedRun,
  deps: Pick<PiRpcSessionDeps, 'keptWork'>
): Promise<void> {
  if (!relayed.relayed.reattached) {
    return
  }
  // Older than anything the replay holds, so its own status lines update these after.
  const { child } = relayed.relayed
  for (const { seq } of child.attachResult?.kept ?? []) {
    const frame = keptFrame(child.kept.lines.get(seq))
    if (frame) {
      session.dialogs.restore(frame)
    }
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
