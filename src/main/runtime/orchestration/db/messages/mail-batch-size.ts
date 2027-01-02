import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { MessageRow, MessageType } from '../orchestration-records'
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
  return (
    MESSAGE_FRAME_BYTES + Math.max(json, Buffer.byteLength(plain) + payloadGrowthBytes(payload))
  )
}

/** Plain text prints the payload `{"a":{"b":1,"c":[]}}` as `a.b=1 a.c=none`: every value repeats its
 *  keys, an empty list becomes a word, and an object in a list is quoted JSON. */
function payloadGrowthBytes(payload: string | null): number {
  const count = (value: unknown, above = 0, listed = false): number => {
    if (Array.isArray(value)) {
      return value.length
        ? value.reduce<number>((sum, child) => sum + count(child, 0, true), above)
        : above + 'none'.length - '[]'.length
    }
    if (!isPlainRecord(value)) {
      return above
    }
    if (listed) {
      const json = JSON.stringify(value)
      return JSON.stringify(json).length - json.length
    }
    return Object.entries(value).reduce((sum, [key, child]) => {
      const printedKey = `${JSON.stringify(escapeTerminalControlCharacters(key))}.`
      return sum + count(child, above + Buffer.byteLength(printedKey))
    }, 0)
  }
  try {
    return count(JSON.parse(payload ?? 'null'))
  } catch {
    // Not JSON, or nested too deep: a check prints it as it was sent.
    return 0
  }
}

/** The room a check that hands over `messages` has left for what it adds to them. */
export function mailBytesLeft(messages: readonly MailText[]): number {
  return messages.reduce((left, message) => left - printedBytes(message), MAIL_BATCH_BYTES)
}

/** The part of `waiting` that one read hands over beside `taken`: most urgent first, then oldest. A
 *  message longer than a whole batch still goes, alone. A check that waits for `wakeTypes` gets one of
 *  those before older mail fills the batch. */
export function fitMailBatch(
  waiting: readonly MessageRow[],
  taken: readonly MailText[] = [],
  wakeTypes: readonly MessageType[] = []
): MessageRow[] {
  const queue = waiting.toSorted(compareMailQueuePosition)
  const awaited = queue.findIndex(({ type }) => wakeTypes.includes(type))
  if (awaited > 0) {
    queue.unshift(...queue.splice(awaited, 1))
  }
  let bytes = taken.reduce((sum, message) => sum + printedBytes(message), 0)
  const fitting = new Set<string>()
  for (const message of queue) {
    bytes += printedBytes(message)
    if (bytes > MAIL_BATCH_BYTES && taken.length + fitting.size > 0) {
      break
    }
    fitting.add(message.id)
  }
  return waiting.filter(({ id }) => fitting.has(id))
}
