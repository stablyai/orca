import type { WorkerSettings } from '../../../../../shared/orchestration/workers/worker-settings'
import { OrchestrationError } from '../../orchestration-error'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'

export const BOT_SIDE_CHAT_NOTICE_SENDER = 'topo:side-chat'

export type TopoAuthoredMail = 'item-mail' | 'bot-request' | 'side-chat-notice'

/** The sender and payload of mail some caller wrote: it may not pose as Topo's own item mail or
 *  carry a bot request's field, which make a receiver admit the payload's image paths. */
export function callerMailProvenance(msg: {
  from: string
  payload?: string
  workerSettings?: WorkerSettings
  topoAuthored?: TopoAuthoredMail
}): string | undefined {
  const { from, payload, topoAuthored } = msg
  if (
    topoAuthored !== 'item-mail' &&
    topoAuthored !== 'side-chat-notice' &&
    (from === BOT_ITEM_MAIL_SENDER || from === BOT_SIDE_CHAT_NOTICE_SENDER)
  ) {
    throw new OrchestrationError('invalid_argument', `${from} is Topo's own sender.`)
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
    (!topoAuthored && key === 'botRequest')
  if (!msg.workerSettings && !Object.keys(parsed).some(reserved)) {
    return payload
  }
  const clean = Object.fromEntries(Object.entries(parsed).filter(([key]) => !reserved(key)))
  if (msg.workerSettings) {
    clean.workerSettings = msg.workerSettings
  }
  return JSON.stringify(clean)
}
