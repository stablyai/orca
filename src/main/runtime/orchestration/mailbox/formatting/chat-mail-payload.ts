// What a chat's mail shows of a payload. The saved message, `check` and `worker-show` keep all of it.
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { isOrcasOwnPayload } from '#shared/agent-session/view/messages/mail-payload-display-text'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { MessageRow } from '../../db/orchestration-records'

type PayloadMail = Pick<MessageRow, 'from_handle' | 'type' | 'payload'>

const REPORT_FIELDS: ReadonlySet<string> = new Set([
  'taskId',
  'dispatchId',
  'outcome',
  'filesModified',
  'reportPath',
  'phase',
  'failureKind',
  'aboutRequest'
])

/** A report's fields without `workerSettings`; null for one with a field or value Orca doesn't know,
 *  which writing it out again could change. */
function knownReport(payload: string): [string, unknown][] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed)) {
    return null
  }
  const fields = Object.entries(parsed).filter(([key]) => key !== 'workerSettings')
  const text = (value: unknown): boolean => typeof value === 'string'
  return fields.every(
    ([key, value]) =>
      REPORT_FIELDS.has(key) && (text(value) || (Array.isArray(value) && value.every(text)))
  )
    ? fields
    : null
}

/** The payload without what Orca writes for itself; null when nothing is left. `namedDispatch`: the
 *  Dispatch the mail's follow-up line names, so the payload need not. */
export function chatMailPayload(message: PayloadMail, namedDispatch?: string): string | null {
  const { payload } = message
  if (!payload) {
    return null
  }
  if (message.from_handle === BOT_ITEM_MAIL_SENDER) {
    return isOrcasOwnPayload(payload) ? null : payload
  }
  const report = message.type === 'worker_done' ? knownReport(payload) : null
  if (!report) {
    return payload
  }
  const kept = report.filter(
    ([key, value]) =>
      key !== 'taskId' &&
      !(key === 'dispatchId' && value === namedDispatch) &&
      !(key === 'outcome' && value === 'succeeded')
  )
  return kept.length > 0 ? JSON.stringify(Object.fromEntries(kept)) : null
}

/** Every payload text a chat's card may hold for `message`, an older build's whole one included. */
export function chatMailPayloadForms(message: PayloadMail): (string | null)[] {
  const named = knownReport(message.payload ?? '')?.find(([key]) => key === 'dispatchId')?.[1]
  return [
    message.payload,
    chatMailPayload(message),
    ...(typeof named === 'string' ? [chatMailPayload(message, named)] : [])
  ]
}
