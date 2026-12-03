import { OrchestrationError } from '../../orchestration-error'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { isDispatchMutationMessageType } from '../../../../../shared/rpc-contract/orchestration/orchestration-params'

export type OrcaAuthoredMail = 'item-mail' | 'bot-request'

/** Reserve Orca's item-mail sender, bot requests, and persisted lifecycle decisions for their own writers. */
export function callerMailProvenance(msg: {
  from: string
  type?: string
  payload?: string
  orcaAuthored?: OrcaAuthoredMail
}): string | undefined {
  const { from, payload, orcaAuthored } = msg
  if (from === BOT_ITEM_MAIL_SENDER && orcaAuthored !== 'item-mail') {
    throw new OrchestrationError(
      'invalid_argument',
      `${BOT_ITEM_MAIL_SENDER} is Orca's own sender.`
    )
  }
  const lifecycle = isDispatchMutationMessageType(msg.type)
  if (!payload || (orcaAuthored && !lifecycle)) {
    return payload
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return payload
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return payload
  }
  if (
    (!lifecycle || !('_orcaLifecycleRejection' in parsed)) &&
    (orcaAuthored || !('botRequest' in parsed))
  ) {
    return payload
  }
  const fields = Object.fromEntries(Object.entries(parsed))
  if (!orcaAuthored) {
    delete fields.botRequest
  }
  // A refusal belongs to the database update that records the lifecycle decision.
  if (lifecycle) {
    delete fields._orcaLifecycleRejection
  }
  return JSON.stringify(fields)
}
