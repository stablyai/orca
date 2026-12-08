import { OrchestrationError } from '../../orchestration-error'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'

export const BOT_SIDE_CHAT_NOTICE_SENDER = 'orca:side-chat'

export const QUOTA_WAIT_SENDER = 'orca:quota-wait'

export type OrcaAuthoredMail = 'item-mail' | 'bot-request' | 'side-chat-notice' | 'quota-wait'

/** The sender and payload of mail some caller wrote: it may not pose as Orca's own item mail or
 *  carry a bot request's field, which make a receiver admit the payload's image paths. */
export function callerMailProvenance(msg: {
  from: string
  payload?: string
  orcaAuthored?: OrcaAuthoredMail
}): string | undefined {
  const { from, payload, orcaAuthored } = msg
  if (orcaAuthored === 'item-mail' || orcaAuthored === 'side-chat-notice') {
    return payload
  }
  if (from === QUOTA_WAIT_SENDER && orcaAuthored === 'quota-wait') {
    return payload
  }
  if (
    from === BOT_ITEM_MAIL_SENDER ||
    from === BOT_SIDE_CHAT_NOTICE_SENDER ||
    from === QUOTA_WAIT_SENDER
  ) {
    throw new OrchestrationError('invalid_argument', `${from} is Orca's own sender.`)
  }
  if (orcaAuthored === 'bot-request' || !payload) {
    return payload
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return payload
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('botRequest' in parsed)) {
    return payload
  }
  return JSON.stringify(
    Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== 'botRequest'))
  )
}
