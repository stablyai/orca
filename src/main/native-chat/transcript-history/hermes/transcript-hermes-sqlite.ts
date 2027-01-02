import type { NativeChatBlock, NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { readHermesConversation } from '../../../ai-vault/scanners/hermes/hermes-state-db-conversations'
import { looksLikeToolError } from '../../../ai-vault/scanners/hermes/hermes-tool-error'
import { readHermesSchema } from '../../../ai-vault/scanners/hermes/hermes-state-db-schema'
import {
  decodedContent,
  displayedMessages,
  readMessageBodies,
  readMessageIdentities,
  type MessageRow
} from '../../../ai-vault/scanners/hermes/hermes-state-db-messages'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { readOpenCodeDatabase } from '../../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
// Electron-free: runs in the SQLite reader worker.

// Import keeps a 16 KiB head of each block; reading more only crosses the worker boundary to be cut.
const BLOCK_TEXT_LIMIT = 64 * 1024
// Under the WSL guest's response frame; the import keeps its own newest 16 MiB of what this returns.
const TRANSCRIPT_BYTES = 24 * 1024 * 1024
// Main deserializes a page in one step, so a page stays small enough not to stall it.
const PAGE_BYTES = 2 * 1024 * 1024

const bounded = (text: string) => sliceAtCodeUnitLimit(text, BLOCK_TEXT_LIMIT)

function textParts(content: unknown, mode: 'display' | 'tool-status' = 'display'): string[] {
  const parts = Array.isArray(content) ? content : [content]
  return parts.flatMap((part): string[] => {
    // Inline images are base64 a transcript can't carry; mark where they were.
    if (asRecord(part)?.type === 'image_url') {
      return mode === 'display' ? ['[image]'] : []
    }
    const text =
      typeof part === 'string'
        ? part
        : asRecord(part)?.type === 'text'
          ? asRecord(part)?.text
          : null
    return typeof text === 'string' && text.trim()
      ? [mode === 'display' ? bounded(text) : text]
      : []
  })
}

function toolCallBlocks(toolCalls: string | null): NativeChatBlock[] {
  let calls: unknown
  try {
    calls = toolCalls ? JSON.parse(toolCalls) : []
  } catch {
    return []
  }
  return (Array.isArray(calls) ? calls : []).flatMap((call): NativeChatBlock[] => {
    const record = asRecord(call)
    const fn = asRecord(record?.function)
    if (typeof fn?.name !== 'string') {
      return []
    }
    const input =
      typeof fn.arguments === 'string'
        ? (parseJsonObject(fn.arguments) ?? fn.arguments)
        : fn.arguments
    return [
      {
        type: 'tool-call',
        name: fn.name,
        input,
        ...(typeof record?.id === 'string' ? { callId: record.id } : {})
      }
    ]
  })
}

export type HermesChatTranscriptPage = {
  messages: NativeChatMessage[]
  bytes: number
  /** Continues with the rows older than this page; null at the start of history. */
  nextCursor: string | null
  /** Folded row-ID aliases per message ID, populated only for rows folded across compaction carries. */
  aliasIdsByMessageId: Record<string, string[]>
}

type ExpandedRow = {
  messages: NativeChatMessage[]
  aliases: [string, string[]][]
}

/** One Hermes display row as chat messages: its reasoning, then its text and tool calls or its tool result. */
function hermesChatMessages(
  row: MessageRow,
  identity?: { stableId?: string; aliasIds?: readonly string[] }
): ExpandedRow {
  const baseId = identity?.stableId ?? `${row.session_id}:${row.id}`
  const aliasBases = identity?.aliasIds ?? []
  const base = { id: baseId, timestamp: row.timestamp * 1000 }
  const content = decodedContent(row)
  if (row.role === 'tool') {
    // The exit code can follow a long log. Image placeholders would invalidate the JSON.
    const failed =
      row.tool_error === 1 ||
      (Array.isArray(content) && looksLikeToolError(textParts(content, 'tool-status').join('\n')))
    const output = bounded(
      Array.isArray(content)
        ? textParts(content).join('\n')
        : typeof content === 'string'
          ? content
          : JSON.stringify(content ?? '')
    )
    return {
      messages: [
        {
          ...base,
          role: 'tool',
          blocks: [
            {
              type: 'tool-result',
              output,
              ...(failed ? { isError: true } : {}),
              ...(row.tool_call_id ? { callId: row.tool_call_id } : {})
            }
          ],
          source: 'transcript'
        }
      ],
      aliases: aliasBases.length > 0 ? [[baseId, [...aliasBases]]] : []
    }
  }
  if (row.role !== 'user' && row.role !== 'assistant') {
    return { messages: [], aliases: [] }
  }
  const messages: NativeChatMessage[] = []
  const aliases: [string, string[]][] = []
  const text = textParts(content).map((part): NativeChatBlock => ({ type: 'text', text: part }))
  const calls = row.role === 'assistant' ? toolCallBlocks(row.tool_calls) : []
  const parts = (row.reasoning?.trim() ? 1 : 0) + (text.length > 0 ? 1 : 0) + calls.length
  // Each part is its own item, as tool calls render as tool items only on their own.
  const idFor = (prefix: string, suffix: string) => (parts > 1 ? `${prefix}:${suffix}` : prefix)
  const recordAliases = (messageId: string, suffix: string) => {
    if (aliasBases.length > 0) {
      aliases.push([messageId, aliasBases.map((aliasBase) => idFor(aliasBase, suffix))])
    }
  }
  if (row.role === 'assistant' && row.reasoning?.trim()) {
    const messageId = idFor(baseId, 'reasoning')
    messages.push({
      ...base,
      id: messageId,
      role: 'reasoning',
      blocks: [{ type: 'text', text: bounded(row.reasoning) }],
      source: 'transcript'
    })
    recordAliases(messageId, 'reasoning')
  }
  if (text.length > 0) {
    const messageId = idFor(baseId, 'text')
    messages.push({ ...base, id: messageId, role: row.role, blocks: text, source: 'transcript' })
    recordAliases(messageId, 'text')
  }
  calls.forEach((call, index) => {
    const suffix = `call:${index}`
    const messageId = idFor(baseId, suffix)
    messages.push({
      ...base,
      id: messageId,
      role: 'assistant',
      blocks: [call],
      source: 'transcript'
    })
    recordAliases(messageId, suffix)
  })
  return { messages, aliases }
}

/** The newest rows older than `olderThan` that fit the budgets. A first row over `maxBytes` is still
 *  returned, unless `refuseOversizedRow` makes the read null. */
function readHermesRows(args: {
  dbPath: string
  sessionId: string
  maxBytes: number
  maxMessages?: number
  olderThan?: string
  includeAliases?: boolean
  refuseOversizedRow?: boolean
}): HermesChatTranscriptPage | null {
  return readOpenCodeDatabase({
    dbPath: args.dbPath,
    read: (db) => {
      const schema = readHermesSchema(db, args.dbPath)
      const conversation = schema && readHermesConversation(db, schema, args.sessionId)
      if (!schema || !conversation) {
        return null
      }
      const newestFirst = displayedMessages(
        readMessageIdentities(db, schema, conversation)
      ).toReversed()
      const stableIdOf = (row: (typeof newestFirst)[number]) =>
        row.stableId ?? `${row.session_id}:${row.id}`
      let start = 0
      if (args.olderThan !== undefined) {
        start = newestFirst.findIndex((row) => stableIdOf(row) === args.olderThan) + 1
        if (start === 0) {
          throw new Error('Hermes history changed between pages')
        }
      }
      const remaining = newestFirst.slice(start)
      const identityByRowId = new Map(remaining.map((row) => [row.id, row] as const))
      const rows: ExpandedRow[] = []
      let bytes = 0
      let messageCount = 0
      let oldestRead: string | null = null
      let nextCursor: string | null = null
      for (const row of readMessageBodies(db, schema, remaining, {
        full: true,
        tools: true,
        toolErrors: true,
        textChars: BLOCK_TEXT_LIMIT
      })) {
        const identity = identityByRowId.get(row.id)
        const expanded = hermesChatMessages(row, {
          stableId: identity?.stableId,
          aliasIds: args.includeAliases ? identity?.aliasIds : undefined
        })
        const rowBytes = [...expanded.messages, ...expanded.aliases].reduce(
          (total, entry) => total + Buffer.byteLength(JSON.stringify(entry)),
          0
        )
        if (args.refuseOversizedRow && rows.length === 0 && rowBytes > args.maxBytes) {
          return null
        }
        messageCount += expanded.messages.length
        if (
          rows.length > 0 &&
          (bytes + rowBytes > args.maxBytes || messageCount > (args.maxMessages ?? Infinity))
        ) {
          nextCursor = oldestRead
          break
        }
        bytes += rowBytes
        rows.push(expanded)
        oldestRead = identity ? stableIdOf(identity) : null
      }
      const ordered = rows.toReversed()
      return {
        messages: ordered.flatMap((entry) => entry.messages),
        aliasIdsByMessageId: Object.fromEntries(ordered.flatMap((entry) => entry.aliases)),
        bytes,
        nextCursor
      }
    }
  })
}

/** One page of a Hermes conversation, oldest first within it, plus folded row-ID aliases for
 *  overlap matching; null when the store doesn't hold it or its next row alone exceeds a page.
 *  Throws when the `olderThan` row is no longer displayed. */
export function readHermesChatTranscriptWithAliases(args: {
  dbPath: string
  sessionId: string
  limit?: number
  olderThan?: string
}): HermesChatTranscriptPage | null {
  return readHermesRows({
    dbPath: args.dbPath,
    sessionId: args.sessionId,
    olderThan: args.olderThan,
    maxMessages: args.limit,
    maxBytes: PAGE_BYTES,
    includeAliases: true,
    refuseOversizedRow: true
  })
}

/** A Hermes conversation's newest history that fits the transcript budget, as Hermes displays it,
 *  oldest first; null when the store doesn't hold it. */
export function readHermesChatTranscript(args: {
  dbPath: string
  sessionId: string
}): NativeChatMessage[] | null {
  const { dbPath, sessionId } = args
  return readHermesRows({ dbPath, sessionId, maxBytes: TRANSCRIPT_BYTES })?.messages ?? null
}

/** Whether the store holds this Hermes session, without reading its messages. */
export function hasHermesSession(args: { dbPath: string; sessionId: string }): boolean {
  return readOpenCodeDatabase({
    dbPath: args.dbPath,
    read: (db) =>
      !!readHermesSchema(db, args.dbPath) &&
      db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(args.sessionId) !== undefined
  })
}
