// A person's choice about a paired server: let its agents message agents here, or not. Allowing
// admits every ask waiting behind the server's prompt; Not now (or turning it off) declines them and
// every later one without asking again. An older phone's "Allow once" delivers that one message and
// leaves the switch as it was; its always counts as allow, deny as Not now.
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
import { ClientAskPayload } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { declineHeldPairedServerAsk, safeJson } from './paired-server-ask-decline'
import { admitPairedServerAsksNow } from './paired-server-asks-loop'
import { isPairedServerAskAdmitting } from './paired-server-ask-admission'
import { notifyPairedServerCardsChanged } from './paired-server-card-notices'
import { pairedServerLabel } from './paired-server-display-name'
import {
  mergePairedAskEffects,
  noPairedAskEffects,
  publishPairedAskEffects
} from './paired-server-ask-effects'

export type PairedServerDecision = 'allow' | 'not_now' | 'once' | 'always' | 'deny'

export type PairedServerRoute = { serverKey: string; environmentId: string }

const allows = (decision: Exclude<PairedServerDecision, 'once'>): boolean =>
  decision === 'allow' || decision === 'always'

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
  const effects = runLifecycleWriteTransaction(db.db, 'paired_server_decision', () => {
    if (stillWaiting && !stillWaiting()) {
      return null
    }
    const settled = noPairedAskEffects()
    settled.cards = 'all'
    setPairedServerAccess(db, { ...route, state: allowed ? 'allowed' : 'dismissed' })
    if (allowed) {
      admitPairedServerCardsOf(db, route.serverKey)
      return settled
    }
    // Admitted but not yet delivered goes too; one delivering now is the admission pass's.
    const held = [
      ...listPairedServerAsks(db, { state: 'card', serverKey: route.serverKey }),
      ...listPairedServerAsks(db, { state: 'admit', serverKey: route.serverKey })
    ].filter((row) => !isPairedServerAskAdmitting(row.message_id))
    for (const row of held) {
      mergePairedAskEffects(
        settled,
        declineHeldPairedServerAsk(runtime, row, { kind: 'server_blocked', serverName })
      )
    }
    return settled
  })
  if (!effects) {
    return false
  }
  publishPairedAskEffects(runtime, db, effects)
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
  // A card naming an item number (each computer's own), or one that can't be read, grants nothing
  // whatever the answer: it alone is declined, the server's switch stays as it was, and nothing is
  // admitted.
  if (!isAdmissibleCard(card.payload)) {
    return declineInadmissibleCard(runtime, messageId)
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
  return applyAccess(
    runtime,
    { serverKey: card.server_key, environmentId: card.environment_id },
    allows(decision),
    serverName,
    () => getPairedServerAsk(db, messageId)?.state === 'card'
  )
}

function isAdmissibleCard(payload: string): boolean {
  const ask = ClientAskPayload.safeParse(safeJson(payload))
  return ask.success && ask.data.item === undefined
}

function declineInadmissibleCard(runtime: OrcaRuntimeService, messageId: string): boolean {
  const db = runtime.getOrchestrationDb()
  const effects = runLifecycleWriteTransaction(db.db, 'paired_server_decision', () => {
    const row = getPairedServerAsk(db, messageId)
    if (row?.state !== 'card') {
      return null
    }
    // The server's next waiting ask, if any, shows the prompt.
    const declined = declineHeldPairedServerAsk(runtime, row)
    declined.cards = 'all'
    return declined
  })
  if (!effects) {
    return false
  }
  publishPairedAskEffects(runtime, db, effects)
  return true
}
