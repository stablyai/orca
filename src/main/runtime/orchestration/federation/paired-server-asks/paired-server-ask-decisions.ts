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

// Per database: how often each environment's pairing was removed, and the removed pairings. A host
// added again can keep its environment id (WSL does), so only the old pairing is refused.
type Retired = { removals: Map<string, number>; pairings: Set<string> }
const retiredByDb = new WeakMap<object, Retired>()

function retiredOf(runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>): Retired {
  const db = runtime.getOrchestrationDb()
  let retired = retiredByDb.get(db)
  if (!retired) {
    retired = { removals: new Map(), pairings: new Set() }
    retiredByDb.set(db, retired)
  }
  return retired
}

/** The pairing is gone: a switch change still on its way never writes for it. */
export function retirePairedServerAccess(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  environmentId: string,
  pairing: string | undefined
): void {
  const retired = retiredOf(runtime)
  retired.removals.set(environmentId, (retired.removals.get(environmentId) ?? 0) + 1)
  if (pairing) {
    retired.pairings.add(pairing)
  }
}

/** Taken before a write's first await: false once the environment's pairing was removed since, or
 *  when `pairing` is one already removed. */
export function pairedServerPairingWatch(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  environmentId: string
): (pairing?: string) => boolean {
  const retired = retiredOf(runtime)
  const removals = retired.removals.get(environmentId) ?? 0
  return (pairing) =>
    (retired.removals.get(environmentId) ?? 0) === removals &&
    !(pairing && retired.pairings.has(pairing))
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
    if (stillWaiting && !stillWaiting()) {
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
  allowed: boolean,
  stillPaired: () => boolean = pairedServerPairingWatch(runtime, route.environmentId)
): Promise<boolean> {
  const serverName = await pairedServerName(runtime, route.environmentId)
  return applyAccess(runtime, route, allowed, serverName, stillPaired)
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
  const stillPaired = pairedServerPairingWatch(runtime, card.environment_id)
  return applyAccess(
    runtime,
    { serverKey: card.server_key, environmentId: card.environment_id },
    allows(decision),
    await pairedServerName(runtime, card.environment_id),
    () => stillPaired() && getPairedServerAsk(db, messageId)?.state === 'card'
  )
}
