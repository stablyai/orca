import {
  BOT_SIDE_CHAT_NOTICE_SENDER,
  RUN_COORDINATOR_NOTICE_SENDER
} from '#shared/orchestration/mailbox/background-wake-sender'
import type { WorkerSettings } from '#shared/orchestration/workers/worker-settings'
import { OrchestrationError } from '../../orchestration-error'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'

export { BOT_SIDE_CHAT_NOTICE_SENDER }

export type OrcaAuthoredMail =
  | 'item-mail'
  | 'bot-request'
  | 'side-chat-notice'
  | 'run-coordinator-notice'

/** The sender and payload of mail some caller wrote: it may not pose as Orca's own item mail or
 *  carry a bot request's field, which make a receiver admit the payload's image paths, or name the
 *  request it is about (`aboutRequest`), which says whom it is for. */
export function callerMailProvenance(msg: {
  from: string
  payload?: string
  workerSettings?: WorkerSettings
  orcaAuthored?: OrcaAuthoredMail
  aboutRequest?: string
}): string | undefined {
  const { from, orcaAuthored, aboutRequest } = msg
  const payload = msg.payload ?? (aboutRequest && '{}')
  if (
    orcaAuthored !== 'item-mail' &&
    orcaAuthored !== 'side-chat-notice' &&
    (from === BOT_ITEM_MAIL_SENDER || from === BOT_SIDE_CHAT_NOTICE_SENDER)
  ) {
    throw new OrchestrationError('invalid_argument', `${from} is Orca's own sender.`)
  }
  if (orcaAuthored !== 'run-coordinator-notice' && from === RUN_COORDINATOR_NOTICE_SENDER) {
    throw new OrchestrationError('invalid_argument', `${from} is Orca's own sender.`)
  }
  if (!payload) {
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
  const reserved = (key: string) =>
    key === 'workerSettings' ||
    key.startsWith('workerSettings.') ||
    key === 'aboutRequest' ||
    (!orcaAuthored && key === 'botRequest')
  if (!msg.workerSettings && !aboutRequest && !Object.keys(parsed).some(reserved)) {
    return payload
  }
  const clean = Object.fromEntries(Object.entries(parsed).filter(([key]) => !reserved(key)))
  if (msg.workerSettings) {
    clean.workerSettings = msg.workerSettings
  }
  return JSON.stringify(aboutRequest ? { ...clean, aboutRequest } : clean)
}
