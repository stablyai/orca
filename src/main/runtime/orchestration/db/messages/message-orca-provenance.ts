import type { WorkerSettings } from '../../../../../shared/orchestration/workers/worker-settings'
import { OrchestrationError } from '../../orchestration-error'
import {
  isReservedOrcaSender,
  type OrcaSenderMail
} from '../../../../../shared/orchestration/mailbox/orca-sender'

export type OrcaAuthoredMail = OrcaSenderMail | 'bot-request'

/** The sender and payload of mail some caller wrote: it may not pose as one of Orca's own senders, or
 *  carry a bot request's field, which make a receiver admit the payload's image paths. */
export function callerMailProvenance(msg: {
  from: string
  payload?: string
  workerSettings?: WorkerSettings
  orcaAuthored?: OrcaAuthoredMail
}): string | undefined {
  const { from, payload, orcaAuthored } = msg
  if (orcaAuthored !== undefined && orcaAuthored !== 'bot-request') {
    return payload
  }
  if (isReservedOrcaSender(from)) {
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
    (!orcaAuthored && key === 'botRequest')
  if (!msg.workerSettings && !Object.keys(parsed).some(reserved)) {
    return payload
  }
  const clean = Object.fromEntries(Object.entries(parsed).filter(([key]) => !reserved(key)))
  if (msg.workerSettings) {
    clean.workerSettings = msg.workerSettings
  }
  return JSON.stringify(clean)
}
