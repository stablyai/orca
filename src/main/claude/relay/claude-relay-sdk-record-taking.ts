import { StringDecoder } from 'node:string_decoder'
import {
  readJsonObjectMembers,
  readTrailingJsonObjectStringMember
} from '../../ai-vault/parsing/session-json-object'
import type { ProviderRelayRecordTaking } from '../../provider-relay/relayed-provider-consumption'

const UUID_KEY = '"uuid":"'
const USER_PREFIX = '{"type":"user"'
const COMMA = 0x2c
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
const UNNUMBERED_USER = Symbol('unnumbered-user')
type FrameKey = string | null | typeof UNNUMBERED_USER
const ENVELOPE = new Set(['type', 'uuid'])

/** The CLI writes the id after the body for the remaining message types. */
function lineUuid(line: string): string | null {
  const at = line.lastIndexOf(UUID_KEY)
  if (at === -1) {
    return null
  }
  const start = at + UUID_KEY.length
  const end = line.indexOf('"', start)
  if (end === -1) {
    return null
  }
  return stringField(line.slice(start - 1, end + 1))
}

function frameKey(line: string): FrameKey {
  // On user lines a nested tool result can contain another uuid after the envelope's; verify a
  // trailing suffix is at the top level before falling back to a full top-level member walk.
  if (line.startsWith(USER_PREFIX)) {
    if (line.charCodeAt(USER_PREFIX.length) === COMMA) {
      const uuid = readTrailingJsonObjectStringMember(line, 'uuid', ENVELOPE)
      if (uuid) {
        return uuid
      }
    }
    return envelopeKey(line)
  }
  if (!line.startsWith('{"type":"')) {
    return envelopeKey(line)
  }
  return CONTROL_PREFIXES.some((prefix) => line.startsWith(prefix))
    ? TAKEN_ON_REACH
    : lineUuid(line)
}

// Match the SDK's outer id without parsing a second copy of a large tool result.
function envelopeKey(line: string): FrameKey {
  const fields = readJsonObjectMembers(line, ENVELOPE, { validate: true })
  if (!fields) {
    return null
  }
  const type = stringField(fields.get('type'))
  if (type && TAKEN_ON_READ.includes(type)) {
    return TAKEN_ON_REACH
  }
  const uuid = stringField(fields.get('uuid'))
  if (uuid || type !== 'user') {
    return uuid
  }
  return UNNUMBERED_USER
}

function stringField(raw: string | undefined): string | null {
  if (!raw?.startsWith('"')) {
    return null
  }
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === 'string' && value ? value : null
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
        const key = frameKey(part)
        ids.push(key)
        if (key === TAKEN_ON_REACH) {
          // The relay counts a line only after handing it on, which reaches this read first.
          queueMicrotask(takeReached)
        }
      }
    },
    handled: (message) => {
      const key =
        typeof message.uuid === 'string' && message.uuid
          ? message.uuid
          : message.type === 'user'
            ? UNNUMBERED_USER
            : null
      if (key === null) {
        return
      }
      const at = ids.indexOf(key, head)
      if (at === -1) {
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
