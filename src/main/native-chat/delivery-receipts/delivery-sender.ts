import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { DeliverySender, DeliverySenderKind } from './delivery-receipt-contract'

type SenderFacts = Pick<
  AgentJournalMessageItem,
  'from' | 'typedBy' | 'origin' | 'asker' | 'automationRun' | 'memorySource'
>

const NO_IDENTITY = { name: null, id: null, chatId: null, host: null }

function only(kind: DeliverySenderKind): DeliverySender {
  return { kind, ...NO_IDENTITY }
}

/**
 * The sender as Orca recorded it, never as the text names it: a pasted or forwarded "From:" line is
 * the paster's. Owner needs the proof `typedInOrcaByOwner` uses, this host's own window; a paired
 * device only declares its account. A message Orca cannot place is `unknown`, never the owner's.
 */
export function deliverySender(body: SenderFacts): DeliverySender {
  const from = body.from
  if (from) {
    const sender = from.senders.length === 1 ? from.senders[0]! : null
    if (!sender) {
      return only('agent')
    }
    const kind = sender.bot ? 'bot' : sender.relation === 'worker' ? 'worker' : 'agent'
    return {
      kind,
      name: sender.name,
      id: sender.party.address,
      chatId: sender.party.orcaSessionId,
      host: sender.host ?? null
    }
  }
  if (body.origin === 'connector' || body.asker) {
    return { ...only('connector'), name: body.asker?.name ?? null, id: body.asker?.userId ?? null }
  }
  if (body.origin === 'automation-run' || body.memorySource !== undefined) {
    return {
      ...only('automation'),
      name: body.memorySource ?? null,
      id: body.automationRun?.runId ?? null
    }
  }
  if (body.origin === 'bot-created' || body.origin === 'took-over') {
    return only('orca')
  }
  if (body.origin !== undefined && body.origin !== 'card-answer') {
    return only('unknown')
  }
  const typedBy = body.typedBy
  if (typedBy?.by === 'host') {
    return only('owner')
  }
  if (typedBy?.by === 'device') {
    return {
      ...only('paired-device'),
      name: typedBy.account ?? null,
      host: typedBy.computer ?? null
    }
  }
  if (typedBy?.by === 'agent') {
    return only('agent')
  }
  return only('unknown')
}
