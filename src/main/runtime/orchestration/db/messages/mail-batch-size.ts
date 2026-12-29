import type { MessageRow } from '../orchestration-records'
import { compareMailQueuePosition } from './message-priority-order'

// Reading marks mail handled, so one read must fit what an agent's shell tool shows its model: Codex
// cuts the middle out past 10,000 tokens (40,000 bytes), Claude Code shows 30,000 characters.
const MAIL_BATCH_BYTES = 24_000
// The lines a check prints around each message.
const MESSAGE_FRAME_BYTES = 300

type MailText = Pick<MessageRow, 'subject' | 'body' | 'payload'>

const mailBytes = ({ subject, body, payload }: MailText): number =>
  MESSAGE_FRAME_BYTES + Buffer.byteLength(`${subject}${body}${payload ?? ''}`)

/** The part of `waiting` that one read hands over beside `taken`: most urgent first, then oldest. A
 *  message longer than a whole batch still goes, alone. */
export function fitMailBatch(
  waiting: readonly MessageRow[],
  taken: readonly MailText[] = []
): MessageRow[] {
  let bytes = taken.reduce((sum, message) => sum + mailBytes(message), 0)
  const fitting = new Set<string>()
  for (const message of waiting.toSorted(compareMailQueuePosition)) {
    bytes += mailBytes(message)
    if (bytes > MAIL_BATCH_BYTES && taken.length + fitting.size > 0) {
      break
    }
    fitting.add(message.id)
  }
  return waiting.filter(({ id }) => fitting.has(id))
}
