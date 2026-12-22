import { StringDecoder } from 'node:string_decoder'
import type { ProviderRelayRecordTaking } from '../../provider-relay/relayed-provider-consumption'

const UUID_KEY = '"uuid":"'
/** Lines the SDK takes on read and never yields: answers to this app's requests, the agent's own
 *  requests (answered through callbacks) and transport lines. Each counts once every line before it
 *  does, so the last one before an exit never waits for a message that won't come. */
const TAKEN_ON_READ = [
  'control_response',
  'control_request',
  'control_cancel_request',
  'keep_alive',
  'transcript_mirror'
]
const CONTROL_PREFIXES = TAKEN_ON_READ.map((type) => `{"type":"${type}"`)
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
    return typeof id === 'string' && id ? id : null
  } catch {
    return null
  }
}

function frameKey(line: string): FrameKey {
  if (!line.startsWith('{"type":"')) {
    return unorderedKey(line)
  }
  if (line.startsWith('{"type":"user"')) {
    return USER_FRAME
  }
  return CONTROL_PREFIXES.some((prefix) => line.startsWith(prefix))
    ? TAKEN_ON_REACH
    : lineUuid(line)
}

// A reordered control must never stand in for the next user message. Keep large payloads out of JSON.parse.
function unorderedKey(line: string): FrameKey {
  if (line.length <= 16_384) {
    try {
      const frame: unknown = JSON.parse(line)
      if (frame && typeof frame === 'object' && 'type' in frame) {
        if (frame.type === 'user') {
          return USER_FRAME
        }
        if (typeof frame.type === 'string' && TAKEN_ON_READ.includes(frame.type)) {
          return TAKEN_ON_REACH
        }
        return 'uuid' in frame && typeof frame.uuid === 'string' && frame.uuid ? frame.uuid : null
      }
    } catch {
      return null
    }
  }
  const id = lineUuid(line)
  // Never skip a possible user line for a later one, even if its ID is buried in a large frame.
  return line.includes('"user"') || line.includes('\\u') ? { id } : id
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
        const key = frameKey(part)
        ids.push(key)
        if (key === TAKEN_ON_REACH) {
          // The relay counts a line only after handing it on, which reaches this read first.
          queueMicrotask(takeReached)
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
