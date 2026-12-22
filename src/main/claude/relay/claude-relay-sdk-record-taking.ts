import { StringDecoder } from 'node:string_decoder'
import type { ProviderRelayRecordTaking } from '../../provider-relay/relayed-provider-consumption'

const UUID_KEY = '"uuid":"'
/** Lines the SDK takes on read and never yields: answers to this app's requests, the agent's own
 *  requests (answered through callbacks) and transport lines. Each counts once every line before it
 *  does, so the last one before an exit never waits for a message that won't come. */
const TAKEN_ON_READ = [
  '{"type":"control_response"',
  '{"type":"control_request"',
  '{"type":"control_cancel_request"',
  '{"type":"keep_alive"',
  '{"type":"transcript_mirror"'
]
/** Marks a held line that counts as taken as soon as every line before it is. */
const TAKEN_ON_REACH = ''
// The SDK yields user frames in order. Their tool_use_result can put another uuid after the envelope's.
const USER_FRAME = { id: null }
type FrameKey = string | null | { id: string | null }

/** The CLI writes the id after the body for the remaining message types. */
function lineUuid(line: string): string | null {
  const at = line.lastIndexOf(UUID_KEY)
  if (at === -1) {
    return null
  }
  const start = at + UUID_KEY.length
  const end = line.indexOf('"', start)
  // Parsed, not sliced: a slice would keep the whole line alive for as long as its id is held.
  if (end === -1) {
    return null
  }
  // A nested key can carry an escaped quote; an unreadable id only holds acks back.
  try {
    const id: unknown = JSON.parse(line.slice(at + UUID_KEY.length - 1, end + 1))
    return typeof id === 'string' ? id : null
  } catch {
    return null
  }
}

/**
 * The SDK reads a relayed agent's lines as they come and queues their messages while Orca's reader
 * waits, so acks follow the messages Orca handled. A line the SDK keeps to itself
 * counts once every line before it does, so an idle chat's answers can't pile up; a line whose id
 * can't be read counts once a later message is handled.
 */
export function claudeRelaySdkRecordTaking(records: ProviderRelayRecordTaking): {
  /** Each chunk the SDK reads, in the same tick. */
  observe: (chunk: Buffer | string) => void
  /** After Orca handled a message the SDK yielded. */
  handled: (message: Record<string, unknown>) => void
} {
  records.claim()
  const decoder = new StringDecoder('utf8')
  let partial = ''
  let ids: FrameKey[] = []
  let head = 0
  const compact = (): void => {
    if (head > 1_024 && head * 2 > ids.length) {
      ids = ids.slice(head)
      head = 0
    }
  }
  const takeReached = (): void => {
    while (head < ids.length && ids[head] === TAKEN_ON_REACH) {
      ids[head] = null
      head += 1
      records.taken()
    }
    compact()
  }
  return {
    observe: (chunk) => {
      const parts = (partial + (typeof chunk === 'string' ? chunk : decoder.write(chunk))).split(
        '\n'
      )
      partial = parts.pop() ?? ''
      for (const part of parts) {
        if (!/\S/.test(part)) {
          continue
        }
        if (part.startsWith('{"type":"user"')) {
          ids.push(USER_FRAME)
        } else if (!part.startsWith('{"type":"')) {
          // Unknown field order: keep the id, but never skip a possible user frame for a later one.
          ids.push({ id: lineUuid(part) })
        } else if (TAKEN_ON_READ.some((prefix) => part.startsWith(prefix))) {
          ids.push(TAKEN_ON_REACH)
          // The relay counts a line only after handing it on, which reaches this read first.
          queueMicrotask(takeReached)
        } else {
          ids.push(lineUuid(part))
        }
      }
    },
    handled: (message) => {
      const id = typeof message.uuid === 'string' && message.uuid ? message.uuid : undefined
      const user = message.type === 'user'
      if (!id && !user) {
        return
      }
      let at = head
      for (; at < ids.length; at++) {
        const key = ids[at]
        if (key && (typeof key === 'string' ? key === id : user || key.id === id)) {
          break
        }
      }
      if (at === ids.length) {
        return
      }
      while (head <= at) {
        ids[head] = null
        head += 1
        records.taken()
      }
      takeReached()
    }
  }
}
