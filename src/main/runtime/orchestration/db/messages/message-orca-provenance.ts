import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { mayWriteAs, type OrcaSenderMail } from '#shared/orchestration/mailbox/orca-sender'
import type { WorkerSettings } from '../../../../../shared/orchestration/workers/worker-settings'
import { OrchestrationError } from '../../orchestration-error'

export { BOT_SIDE_CHAT_NOTICE_SENDER }

export type OrcaAuthoredMail = OrcaSenderMail | 'bot-request'

/** The sender and payload of mail some caller wrote: it may not pose as one of Orca's own senders,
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
  if (!mayWriteAs(from, orcaAuthored)) {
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
