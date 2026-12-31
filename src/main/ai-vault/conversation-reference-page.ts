import { createHash } from 'node:crypto'
import type {
  ConversationReferenceMessage,
  ConversationReferenceRead
} from '#shared/conversation-reference'
import type { TranscriptMessage } from './transcripts/session-transcript-consumers'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

/** Only a folder name from the verified source may leave the reader. */
export function conversationProject(cwd: string | null | undefined): { project?: string } {
  if (!cwd || /^(?:[a-z]:)?[\\/](?:users|home)[\\/][^\\/]+[\\/]*$/i.test(cwd)) {
    return {}
  }
  const project = cwd.split(/[\\/]/).findLast(Boolean)
  return project && project.length <= 255 && !/[:\r\n]|^\.{1,2}$/.test(project) ? { project } : {}
}

const PAGE_CHARACTERS = 24 * 1024
const STALE_CURSOR = 'The conversation or query changed. Read it again without --cursor.'
// The scanner runs in a separate process whose startup graph excludes Zod.
function parseCursor(encoded: string) {
  const value: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).length !== 5 ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !('version' in value) ||
    typeof value.version !== 'string' ||
    !('query' in value) ||
    typeof value.query !== 'string' ||
    !('message' in value) ||
    typeof value.message !== 'number' ||
    !Number.isSafeInteger(value.message) ||
    value.message < 0 ||
    !('offset' in value) ||
    typeof value.offset !== 'number' ||
    !Number.isSafeInteger(value.offset) ||
    value.offset < 0
  ) {
    throw new Error('Invalid cursor fields.')
  }
  return {
    id: value.id,
    version: value.version,
    query: value.query,
    message: value.message,
    offset: value.offset
  }
}

export function collectConversationReferencePage(
  id: string,
  version: string,
  request: ConversationReferenceRead,
  options?: { hashMessages: boolean }
): {
  push: (message: TranscriptMessage) => void
  reset: () => void
  done: () => boolean
  finish: () => {
    messages: ConversationReferenceMessage[]
    nextCursor: string | null
    warnings: string[]
  }
} {
  const query = request.query?.toLocaleLowerCase() ?? ''
  const queryId = createHash('sha256').update(query).digest('hex')
  const startHash = () => (options?.hashMessages ? createHash('sha256').update(version) : null)
  let hash = startHash()
  let expectedVersion: string | undefined
  let start = request.fromMessage ?? 0
  let startOffset = 0
  if (request.cursor) {
    let cursor: ReturnType<typeof parseCursor>
    try {
      cursor = parseCursor(request.cursor)
    } catch {
      throw new Error('Invalid conversation cursor. Read the conversation again without --cursor.')
    }
    if (cursor.id !== id || cursor.query !== queryId || (!hash && cursor.version !== version)) {
      throw new Error(STALE_CURSOR)
    }
    expectedVersion = cursor.version
    start = cursor.message
    startOffset = cursor.offset
  }
  const messages: ConversationReferenceMessage[] = []
  const warnings = new Set<string>()
  let index = 0
  let remaining = PAGE_CHARACTERS
  let next: { message: number; offset: number } | null = null
  const reset = (): void => {
    hash = startHash()
    messages.length = 0
    warnings.clear()
    index = 0
    remaining = PAGE_CHARACTERS
    next = null
  }
  return {
    reset,
    done: () => !hash && next !== null,
    push(message) {
      // Include non-matches and later pages so edits anywhere invalidate the cursor.
      if (hash) {
        const { role, timestamp, text, textTruncated } = message
        hash.update(JSON.stringify([role, timestamp, text.length, textTruncated])).update(text)
      }
      const current = index++
      if (message.textTruncated) {
        warnings.add('Some source content was shortened by its provider reader.')
      }
      if (current < start || next || (query && !message.text.toLocaleLowerCase().includes(query))) {
        return
      }
      if (remaining === 0 || messages.length >= (request.limit ?? 20)) {
        next = { message: current, offset: 0 }
        return
      }
      const offset = current === start ? startOffset : 0
      if (offset > message.text.length) {
        throw new Error(
          hash ? STALE_CURSOR : 'The conversation cursor is outside its source message.'
        )
      }
      const text = sliceAtCodeUnitLimit(message.text.slice(offset), remaining)
      const continued = offset + text.length < message.text.length
      messages.push({
        role: message.role,
        text,
        timestamp: message.timestamp,
        messageIndex: current,
        textOffset: offset,
        continued
      })
      remaining -= text.length
      if (continued) {
        next = { message: current, offset: offset + text.length }
      }
    },
    finish() {
      const currentVersion = hash?.copy().digest('hex') ?? version
      if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
        throw new Error(STALE_CURSOR)
      }
      return {
        messages,
        nextCursor: next
          ? Buffer.from(
              JSON.stringify({
                id,
                version: currentVersion,
                query: queryId,
                ...next
              })
            ).toString('base64url')
          : null,
        warnings: [...warnings]
      }
    }
  }
}
