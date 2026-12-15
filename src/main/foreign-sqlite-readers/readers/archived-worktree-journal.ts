import { existsSync } from 'node:fs'
import type {
  ArchivedWorktreeChatMessage,
  ArchivedWorktreeChatToolCall
} from '../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import {
  formatToolInputPreview,
  truncateToolPreview
} from '../../archived-worktree-chats/archived-worktree-tool-preview'
import { tableExists } from '../../opencode-usage/schema-helpers'
import { readOpenCodeDatabase } from '../../ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open'
import type { ArchivedWorktreeJournalReadResult } from '../archived-worktree-journal-result'

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

const EMPTY_RESULT: ArchivedWorktreeJournalReadResult = {
  found: false,
  messages: [],
  hasMore: false
}

/** Runs inside the foreign SQLite reader worker thread so SQLite opens never block main. */
export function readArchivedWorktreeJournal(args: {
  dbPath: string
  orcaSessionId: string
  limit: number
}): ArchivedWorktreeJournalReadResult {
  if (!existsSync(args.dbPath)) {
    return EMPTY_RESULT
  }
  const result = readOpenCodeDatabase({
    dbPath: args.dbPath,
    read: (db) => {
      if (!tableExists(db, 'journal_chat_state') || !tableExists(db, 'journal_items')) {
        return EMPTY_RESULT
      }
      const chatState = asRecord(
        db
          .prepare('SELECT epoch FROM journal_chat_state WHERE session_id = ?')
          .get(args.orcaSessionId)
      )
      const epoch = typeof chatState?.epoch === 'string' ? chatState.epoch : null
      if (!epoch) {
        return EMPTY_RESULT
      }
      const hasTailTable = tableExists(db, 'journal_text_tail')
      const rows = db
        .prepare(
          `SELECT item_id, kind, message_role, payload_json
           FROM journal_items
           WHERE session_id = ? AND epoch = ? AND hidden = 0 AND root = 1
             AND kind IN ('message', 'tool-call', 'reasoning')
           ORDER BY sequence ASC`
        )
        .all(args.orcaSessionId, epoch)
      if (!Array.isArray(rows) || rows.length === 0) {
        return EMPTY_RESULT
      }

      const messages: ArchivedWorktreeChatMessage[] = []
      let pendingToolCalls: ArchivedWorktreeChatToolCall[] = []
      let pendingThinking: string[] = []

      const attachPendingToLastAssistant = (): void => {
        const last = messages.at(-1)
        if (!last || last.role !== 'assistant') {
          return
        }
        if (pendingToolCalls.length === 0 && pendingThinking.length === 0) {
          return
        }
        messages[messages.length - 1] = {
          ...last,
          ...(pendingThinking.length > 0
            ? { thinking: [last.thinking, ...pendingThinking].filter(Boolean).join('\n\n') }
            : {}),
          ...(pendingToolCalls.length > 0
            ? { toolCalls: [...(last.toolCalls ?? []), ...pendingToolCalls] }
            : {})
        }
        pendingToolCalls = []
        pendingThinking = []
      }

      for (const rawRow of rows) {
        const row = asRecord(rawRow)
        if (!row || typeof row.payload_json !== 'string') {
          continue
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(row.payload_json)
        } catch {
          continue
        }
        const record = asRecord(parsed)
        const body = record ? asRecord(record.body) : null
        if (!record || !body) {
          continue
        }
        const observedAt =
          typeof record.observedAt === 'number' && Number.isFinite(record.observedAt)
            ? new Date(record.observedAt).toISOString()
            : undefined

        if (body.kind === 'reasoning' && typeof body.text === 'string' && body.text.trim()) {
          pendingThinking.push(body.text.trim())
          continue
        }
        if (body.kind === 'tool-call') {
          const toolName = typeof body.name === 'string' && body.name.trim() ? body.name : 'tool'
          const inputPreview = formatToolInputPreview(body.input)
          const outputPreview =
            typeof body.output === 'string' && body.output.trim()
              ? truncateToolPreview(body.output)
              : undefined
          pendingToolCalls.push({
            name: toolName,
            ...(inputPreview ? { inputPreview } : {}),
            ...(outputPreview ? { outputPreview } : {})
          })
          continue
        }
        if (body.kind !== 'message') {
          continue
        }
        const role =
          body.role === 'user' || body.role === 'assistant' || body.role === 'system'
            ? body.role
            : null
        if (!role || !Array.isArray(body.blocks)) {
          continue
        }

        const textParts: string[] = []
        const inlineToolCalls: ArchivedWorktreeChatToolCall[] = []
        for (const rawBlock of body.blocks) {
          const block = asRecord(rawBlock)
          if (!block) {
            continue
          }
          if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
            textParts.push(block.text)
          } else if (block.type === 'tool-call') {
            const name = typeof block.name === 'string' && block.name.trim() ? block.name : 'tool'
            const inputPreview = formatToolInputPreview(block.input)
            inlineToolCalls.push({ name, ...(inputPreview ? { inputPreview } : {}) })
          }
        }

        if (
          hasTailTable &&
          role === 'assistant' &&
          typeof record.itemId === 'string' &&
          typeof record.revision === 'number' &&
          textParts.length === 1
        ) {
          const tailRows = db
            .prepare(
              `SELECT text FROM journal_text_tail
               WHERE session_id = ? AND epoch = ? AND item_id = ? AND seq > ? ORDER BY seq ASC`
            )
            .all(args.orcaSessionId, epoch, record.itemId, record.revision)
          const suffix = tailRows
            .map((tail) => {
              const tailRec = asRecord(tail)
              return typeof tailRec?.text === 'string' ? tailRec.text : ''
            })
            .join('')
          if (suffix) {
            textParts[0] = `${textParts[0]}${suffix}`
          }
        }

        const mergedToolCalls =
          role === 'assistant' ? [...pendingToolCalls, ...inlineToolCalls] : inlineToolCalls
        const mergedThinking =
          role === 'assistant' && pendingThinking.length > 0
            ? pendingThinking.join('\n\n')
            : undefined
        if (role === 'assistant') {
          pendingToolCalls = []
          pendingThinking = []
        }

        const text = textParts.join('\n\n').trim()
        if (!text && mergedToolCalls.length === 0 && !mergedThinking) {
          continue
        }
        messages.push({
          id: typeof record.itemId === 'string' ? record.itemId : `journal-${messages.length}`,
          role,
          text,
          ...(mergedThinking ? { thinking: mergedThinking } : {}),
          ...(observedAt ? { timestamp: observedAt } : {}),
          ...(mergedToolCalls.length > 0 ? { toolCalls: mergedToolCalls } : {})
        })
      }

      attachPendingToLastAssistant()
      if (messages.length === 0) {
        return EMPTY_RESULT
      }
      const hasMore = messages.length > args.limit
      const sliced = hasMore ? messages.slice(messages.length - args.limit) : messages
      return { found: true, messages: sliced, hasMore }
    }
  })
  return result ?? EMPTY_RESULT
}
