// A person's choice about a paired server: let its agents message agents here, or not. Allowing
// admits every ask waiting behind the server's prompt; Not now (or turning it off) declines them and
// every later one without asking again. An older phone's once/always count as allow, deny as Not now.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  admitPairedServerCardsOf,
  getPairedServerAsk,
  listPairedServerAsks,
  setPairedServerAccess
} from '../../db/federation/paired-server-asks-store'
import { toSafeDisplayLine } from '../../../../../shared/text/display-text-safety'
import { declineHeldPairedServerAsk } from './paired-server-ask-import'
import { admitPairedServerAsksNow } from './paired-server-asks-loop'
import { isPairedServerAskAdmitting } from './paired-server-ask-admission'
import { notifyPairedServerCardsChanged } from './paired-server-card-notices'

export type PairedServerDecision = 'allow' | 'not_now' | 'once' | 'always' | 'deny'

export type PairedServerRoute = { serverKey: string; environmentId: string }

// Pairings removed from this database; a new pairing gets a new environment id.
const retiredRoutes = new WeakMap<object, Set<string>>()

/** The pairing is gone: a switch change still on its way never writes for it again. */
export function retirePairedServerAccess(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  environmentId: string
): void {
  const db = runtime.getOrchestrationDb()
  retiredRoutes.set(db, (retiredRoutes.get(db) ?? new Set()).add(environmentId))
}

const allows = (decision: PairedServerDecision): boolean =>
  decision === 'allow' || decision === 'always' || decision === 'once'

/** The server's name as this computer's own catalog has it, for the decline its askers read. */
export async function pairedServerName(
  runtime: Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer'>,
  environmentId: string
): Promise<string> {
  const name = await runtime
    .resolveOrchestrationWorkerServer(environmentId)
    .then((server) => toSafeDisplayLine(server.name))
    .catch(() => '')
  return name || 'this server'
}

/** Writes the choice and settles what waits behind it, in one write; `stillWaiting` refuses it when
 *  another answer settled the prompt first. */
function applyAccess(
  runtime: OrcaRuntimeService,
  route: PairedServerRoute,
  allowed: boolean,
  serverName: string,
  stillWaiting?: () => boolean
): boolean {
  const db = runtime.getOrchestrationDb()
  const applied = runLifecycleWriteTransaction(db.db, 'paired_server_decision', () => {
    if (retiredRoutes.get(db)?.has(route.environmentId) || (stillWaiting && !stillWaiting())) {
      return false
    }
    setPairedServerAccess(db, { ...route, state: allowed ? 'allowed' : 'dismissed' })
    if (allowed) {
      admitPairedServerCardsOf(db, route.serverKey)
      return true
    }
    // Admitted but not yet delivered goes too; one delivering now is the admission pass's.
    const held = [
      ...listPairedServerAsks(db, { state: 'card', serverKey: route.serverKey }),
      ...listPairedServerAsks(db, { state: 'admit', serverKey: route.serverKey })
    ].filter((row) => !isPairedServerAskAdmitting(row.message_id))
    for (const row of held) {
      declineHeldPairedServerAsk(runtime, row, { kind: 'server_blocked', serverName })
    }
    return true
  })
  if (!applied) {
    return false
  }
  notifyPairedServerCardsChanged(runtime)
  // The loop runs so the server lists the agents here, and answers go back when it can.
  runtime.ensureOrchestrationPeerMailRelay(route.environmentId)
  if (allowed) {
    admitPairedServerAsksNow(runtime, route.environmentId)
  }
  return true
}

/** The server's switch in Settings or a pairing dialog; false when the pairing was removed first. */
export async function setPairedServerAgentAccess(
  runtime: OrcaRuntimeService,
  route: PairedServerRoute,
  allowed: boolean
): Promise<boolean> {
  return applyAccess(runtime, route, allowed, await pairedServerName(runtime, route.environmentId))
}

/** A person's answer to a server's prompt; false when another answer got there first. */
export async function decidePairedServerAsk(
  runtime: OrcaRuntimeService,
  messageId: string,
  decision: PairedServerDecision
): Promise<boolean> {
  const db = runtime.getOrchestrationDb()
  const card = getPairedServerAsk(db, messageId)
  if (card?.state !== 'card') {
    return false
  }
  return applyAccess(
    runtime,
    { serverKey: card.server_key, environmentId: card.environment_id },
    allows(decision),
    await pairedServerName(runtime, card.environment_id),
    () => getPairedServerAsk(db, messageId)?.state === 'card'
  )
}
