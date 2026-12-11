// A person's choice about a paired server: Allow once delivers that one ask and leaves the switch
// unset; Always allow (or turning the switch on) admits every waiting ask and all future ones; Not
// now (or an older client's deny) declines that one ask and leaves the switch unset so later asks
// prompt again. Turning the switch off in Settings declines held and later asks until turned on.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  admitPairedServerCard,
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
import { pairedServerLabel } from './paired-server-display-name'

export type PairedServerDecision = 'allow' | 'not_now' | 'once' | 'always' | 'deny'

export type PairedServerRoute = { serverKey: string; environmentId: string }

/** The server's name as this computer's own catalog has it, for the decline its askers read. */
export async function pairedServerName(
  runtime: Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer'>,
  environmentId: string
): Promise<string> {
  const name = await runtime
    .resolveOrchestrationWorkerServer(environmentId)
    .then((server) => toSafeDisplayLine(pairedServerLabel(server).name))
    .catch(() => '')
  return name || 'this server'
}

function writeDecision<T>(runtime: OrcaRuntimeService, fn: () => T): T {
  return runLifecycleWriteTransaction(runtime.getOrchestrationDb().db, 'paired_server_decision', fn)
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
  const applied = writeDecision(runtime, () => {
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

/** The server's switch in Settings › Bots; false when the pairing was removed first. */
export async function setPairedServerAgentAccess(
  runtime: OrcaRuntimeService,
  route: PairedServerRoute,
  allowed: boolean
): Promise<boolean> {
  const serverName = await pairedServerName(runtime, route.environmentId)
  // The last await: the write follows in the same step, and a removal drops the row after deleting
  // the pairing, so a write either lands before that drop or finds the pairing gone.
  if (!(await runtime.isOrchestrationEnvironmentPaired(route.environmentId))) {
    return false
  }
  return applyAccess(runtime, route, allowed, serverName)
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
  const serverName = await pairedServerName(runtime, card.environment_id)
  // The last await, as for the switch.
  if (!(await runtime.isOrchestrationEnvironmentPaired(card.environment_id))) {
    return false
  }
  if (decision === 'once') {
    if (!admitPairedServerCard(db, messageId)) {
      return false
    }
    // The server's next waiting ask, if any, shows the prompt again.
    notifyPairedServerCardsChanged(runtime)
    runtime.ensureOrchestrationPeerMailRelay(card.environment_id)
    admitPairedServerAsksNow(runtime, card.environment_id)
    return true
  }
  if (decision === 'not_now' || decision === 'deny') {
    // One-shot decline: drops this held ask only, leaving the per-server switch unset.
    const declined = writeDecision(runtime, () => {
      const waiting = getPairedServerAsk(db, messageId)
      if (waiting?.state !== 'card') {
        return false
      }
      declineHeldPairedServerAsk(runtime, waiting, { kind: 'declined' })
      return true
    })
    if (!declined) {
      return false
    }
    notifyPairedServerCardsChanged(runtime)
    runtime.ensureOrchestrationPeerMailRelay(card.environment_id)
    return true
  }
  return applyAccess(
    runtime,
    { serverKey: card.server_key, environmentId: card.environment_id },
    true,
    serverName,
    () => getPairedServerAsk(db, messageId)?.state === 'card'
  )
}
