import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import type { MessageRow } from '../orchestration-records'
import { compareMailQueuePosition } from './message-priority-order'

// Reading marks mail handled, so one read must fit what an agent's shell tool shows its model: Codex
// cuts the middle out past 10,000 tokens (40,000 bytes), Claude Code shows 30,000 characters.
const MAIL_BATCH_BYTES = 24_000
// The lines a check prints around each message.
const MESSAGE_FRAME_BYTES = 300

type MailText = Pick<MessageRow, 'subject' | 'body' | 'payload'>

/** What a check prints, as `--json` or as plain text, whichever is longer. */
function printedBytes({ subject, body, payload }: MailText): number {
  const text = `${subject}\n${body}\n${payload ?? ''}`
  const json = Buffer.byteLength(JSON.stringify(text))
  // A message this long goes alone anyway, and escaping it is slow.
  if (json > MAIL_BATCH_BYTES) {
    return json
  }
  const plain = escapeTerminalControlCharacters(text).replaceAll('\n', '\n  ')
  return MESSAGE_FRAME_BYTES + Math.max(json, Buffer.byteLength(plain))
}

/** The part of `waiting` that one read hands over beside `taken`: most urgent first, then oldest. A
 *  message longer than a whole batch still goes, alone. */
export function fitMailBatch(
  waiting: readonly MessageRow[],
  taken: readonly MailText[] = []
): MessageRow[] {
  let bytes = taken.reduce((sum, message) => sum + printedBytes(message), 0)
  const fitting = new Set<string>()
  for (const message of waiting.toSorted(compareMailQueuePosition)) {
    bytes += printedBytes(message)
    if (bytes > MAIL_BATCH_BYTES && taken.length + fitting.size > 0) {
      break
    }
    fitting.add(message.id)
  }
  return waiting.filter(({ id }) => fitting.has(id))
}
