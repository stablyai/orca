// A paired server's pull loop that runs only to listen for its agents' asks: its pulls go on a ready
// connection alone, so an idle server (a WSL distro) may stop and none is woken or dialed for them;
// with no connection the loop ends, and the server's next verified status starts it again.
import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { listensForPairedServerAsks } from '../paired-server-asks/paired-server-ask-listening'
import type { PairedServerAsksHolder } from '../paired-server-asks/paired-server-asks-loop'
import { peerMailRelayDials, peerMailRelayWants } from './peer-mail-relay-environments'

type ListeningLoop = PairedServerAsksHolder & {
  /** The current pull only listens for asks. */
  listening?: boolean
}

/** Whether the loop pulls again: to announce, for work it has there, or to listen for asks from a
 *  server that can send them while an agent here can take one. */
export function peerMailLoopWants(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  loop: ListeningLoop,
  environmentId: string
): boolean {
  return (
    loop.forceOnce === true ||
    peerMailRelayWants(loop.db, environmentId) ||
    (loop.asks !== null && listensForPairedServerAsks(runtime))
  )
}

/** The next pull's send options: a listening pull goes only on a ready connection. */
export function peerMailPullSend(
  loop: ListeningLoop & { db: OrchestrationDb },
  environmentId: string
): { readyOnly: true } | undefined {
  loop.listening = !loop.forceOnce && !peerMailRelayDials(loop.db, environmentId)
  return loop.listening ? { readyOnly: true } : undefined
}

/** A listening pull found no ready connection: the loop ends without retrying. */
export function listeningPullUnreachable(loop: ListeningLoop, error: unknown): boolean {
  return (
    loop.listening === true &&
    error instanceof OrchestrationError &&
    error.code === 'runtime_unavailable'
  )
}
