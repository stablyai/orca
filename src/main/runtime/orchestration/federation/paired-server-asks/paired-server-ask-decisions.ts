// A person's choice about a paired server: Allow once delivers that one ask and leaves the switch
// unchanged; Always allow (or turning the switch on) admits every waiting ask and all future ones;
// Not now (or an older client's deny) declines that one ask and leaves the switch unchanged so
// later asks prompt again. Turning the switch off in Settings switches back to asking each time.
import type { TopoRuntimeService } from '../../../topo-runtime'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  admitPairedServerCard,
  admitPairedServerCardsOf,
  getPairedServerAsk,
  listPairedServerAsks,
  reholdPairedServerAsk,
  setPairedServerAccess
} from '../../db/federation/paired-server-asks-store'
import { toSafeDisplayLine } from '../../../../../shared/text/display-text-safety'
import { declineHeldPairedServerAsk } from './paired-server-ask-import'
import { admitPairedServerAsksNow } from './paired-server-asks-loop'
import { notifyPairedServerCardsChanged } from './paired-server-card-notices'
import { pairedServerLabel } from './paired-server-display-name'

// Asks explicitly approved via Allow once stay admitted even if the switch flips On -> Off before delivery commits.
const onceApproved = new Set<string>()

export type PairedServerDecision = 'allow' | 'not_now' | 'once' | 'always' | 'deny'

export type PairedServerRoute = { serverKey: string; environmentId: string }

/** The server's name as this computer's own catalog has it, for the decline its askers read. */
export async function pairedServerName(
  runtime: Pick<TopoRuntimeService, 'resolveOrchestrationWorkerServer'>,
  environmentId: string
): Promise<string> {
  const name = await runtime
    .resolveOrchestrationWorkerServer(environmentId)
    .then((server) => toSafeDisplayLine(pairedServerLabel(server).name))
    .catch(() => '')
  return name || 'this server'
}

function writeDecision<T>(runtime: TopoRuntimeService, fn: () => T): T {
  return runLifecycleWriteTransaction(runtime.getOrchestrationDb().db, 'paired_server_decision', fn)
}

/** Writes the switch choice and updates waiting asks in one write; `stillWaiting` refuses it when
 *  another answer settled the prompt first. Turning the switch off returns undelivered asks to cards. */
function applyAccess(
  runtime: TopoRuntimeService,
  route: PairedServerRoute,
  allowed: boolean,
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
    // Off means ask each time: undelivered auto-admitted asks return to cards (including passes
    // still resolving or retrying), while explicit Allow once approvals stay admitted.
    for (const row of listPairedServerAsks(db, { state: 'admit', serverKey: route.serverKey })) {
      if (!onceApproved.has(row.message_id)) {
        reholdPairedServerAsk(db, row.message_id)
      }
    }
    return true
  })
  if (!applied) {
    return false
  }
  notifyPairedServerCardsChanged(runtime)
  // The loop runs so the server updates its bot roster, and answers go back when it can.
  runtime.ensureOrchestrationPeerMailRelay(route.environmentId)
  if (allowed) {
    admitPairedServerAsksNow(runtime, route.environmentId)
  }
  return true
}

/** The server's switch in Settings › Bots; false when the pairing was removed first. */
export async function setPairedServerAgentAccess(
  runtime: TopoRuntimeService,
  route: PairedServerRoute,
  allowed: boolean
): Promise<boolean> {
  // The last await: the write follows in the same step, and a removal drops the row after deleting
  // the pairing, so a write either lands before that drop or finds the pairing gone.
  if (!(await runtime.isOrchestrationEnvironmentPaired(route.environmentId))) {
    return false
  }
  return applyAccess(runtime, route, allowed)
}

/** A person's answer to a server's prompt; false when another answer got there first. */
export async function decidePairedServerAsk(
  runtime: TopoRuntimeService,
  messageId: string,
  decision: PairedServerDecision
): Promise<boolean> {
  const db = runtime.getOrchestrationDb()
  const card = getPairedServerAsk(db, messageId)
  if (card?.state !== 'card') {
    return false
  }
  // The last await, as for the switch.
  if (!(await runtime.isOrchestrationEnvironmentPaired(card.environment_id))) {
    return false
  }
  if (decision === 'once') {
    if (!admitPairedServerCard(db, messageId)) {
      return false
    }
    if (onceApproved.size > 256) {
      for (const id of onceApproved) {
        if (getPairedServerAsk(db, id)?.state !== 'admit') {
          onceApproved.delete(id)
        }
      }
    }
    onceApproved.add(messageId)
    // The server's next waiting ask, if any, shows the prompt again.
    notifyPairedServerCardsChanged(runtime)
    runtime.ensureOrchestrationPeerMailRelay(card.environment_id)
    admitPairedServerAsksNow(runtime, card.environment_id)
    return true
  }
  if (decision === 'not_now' || decision === 'deny') {
    // One-shot decline: drops this held ask only, leaving the per-server switch unchanged.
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
    () => getPairedServerAsk(db, messageId)?.state === 'card'
  )
}
