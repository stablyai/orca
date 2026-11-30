import { existsSync } from 'node:fs'
import {
  isAiVaultAgent,
  type AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import { extractString } from '../../../../shared/text/trimmed-string'
import type SyncDatabase from '../../../sqlite/sync-database'
import { tableExists } from '../../../opencode-usage/schema-helpers'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { asRecord } from '../../parsing/session-record-fields'
import {
  createAccumulator,
  finalizeSession,
  timestampIso,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addDecodedSessionMessage } from '../../parsing/session-scanner-messages'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import {
  extractFullFirstUserPromptText,
  shouldCaptureFullFirstUserPrompt
} from '../../prompts/session-scanner-first-user-prompt'
import {
  captureWithTextBudget,
  OPENCODE_CAPTURE_RECORD_LIMIT
} from '../opencode/sqlite/opencode-transcript-capture-limits'
import { readOpenCodeDatabase } from '../opencode/sqlite/session-scanner-opencode-sqlite-open'
import type {
  DecodedSessionBlock,
  DecodedSessionMessage
} from '../../transcripts/session-decoded-message'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import { resolveOrcaJournalRecordCwd } from './session-scanner-orca-journal-sources'

const PREVIEW_TURNS = 12
const VISIBLE_MESSAGE_WHERE =
  "session_id = ? AND epoch = ? AND hidden = 0 AND root = 1 AND kind = 'message' AND message_role IN ('user', 'assistant')"

function decodeStoredJournalMessage(
  db: SyncDatabase,
  hasTailTable: boolean,
  orcaSessionId: string,
  epoch: string,
  raw: unknown
): DecodedSessionMessage | null {
  if (typeof raw !== 'string') {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const record = asRecord(parsed)
  const body = record ? asRecord(record.body) : null
  if (
    !record ||
    !body ||
    typeof record.itemId !== 'string' ||
    typeof record.revision !== 'number' ||
    typeof record.observedAt !== 'number' ||
    body.kind !== 'message' ||
    (body.role !== 'user' && body.role !== 'assistant') ||
    !Array.isArray(body.blocks)
  ) {
    return null
  }
  const texts: string[] = []
  for (const entry of body.blocks) {
    const block = asRecord(entry)
    if (block?.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text)
    }
  }
  if (hasTailTable && body.role === 'assistant' && texts.length === 1) {
    const tailRows = db
      .prepare(
        `SELECT text FROM journal_text_tail
         WHERE session_id = ? AND epoch = ? AND item_id = ? AND seq > ? ORDER BY seq ASC`
      )
      .all(orcaSessionId, epoch, record.itemId, record.revision)
    const suffix = tailRows.map((row) => String(asRecord(row)?.text ?? '')).join('')
    if (suffix) {
      texts[0] = `${texts[0]}${suffix}`
    }
  }
  const blocks: DecodedSessionBlock[] = texts
    .filter((text) => text.length > 0)
    .map((text) => ({ kind: 'text', text }))
  return blocks.length > 0
    ? { role: body.role, blocks, timestamp: timestampIso(record.observedAt) }
    : null
}

function decodedTextParts(message: DecodedSessionMessage): string[] {
  return message.blocks.flatMap((block) => (block.kind === 'text' ? [block.text] : []))
}

function readOrcaJournalSessionSync(args: {
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  messages?: TranscriptMessageSink
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}): AiVaultSession | null {
  if (!existsSync(args.dbPath)) {
    return null
  }
  return readOpenCodeDatabase({
    dbPath: args.dbPath,
    read: (db) => {
      if (
        !tableExists(db, 'agent_session_records') ||
        !tableExists(db, 'journal_chat_state') ||
        !tableExists(db, 'journal_items')
      ) {
        return null
      }
      const header = asRecord(
        db
          .prepare(
            `SELECT r.record_json, r.adopted_native_id, c.epoch, c.last_sequence, c.last_activity_at
             FROM agent_session_records AS r
             JOIN journal_chat_state AS c ON c.session_id = r.session_id
             WHERE r.session_id = ? AND c.epoch IS NOT NULL`
          )
          .get(args.orcaSessionId)
      )
      const epoch = header ? extractString(header.epoch) : null
      const recordJson = typeof header?.record_json === 'string' ? header.record_json : null
      if (!header || !epoch || !recordJson) {
        return null
      }
      let parsedRecord: Record<string, unknown> | null = null
      try {
        parsedRecord = asRecord(JSON.parse(recordJson))
      } catch {
        return null
      }
      const provider = parsedRecord ? extractString(parsedRecord.provider) : null
      if (!parsedRecord || !provider || !isAiVaultAgent(provider)) {
        return null
      }
      const countRow = asRecord(
        db
          .prepare(`SELECT COUNT(*) AS n FROM journal_items WHERE ${VISIBLE_MESSAGE_WHERE}`)
          .get(args.orcaSessionId, epoch)
      )
      const messageCount = Number(countRow?.n ?? 0)
      if (messageCount <= 0) {
        return null
      }
      const includeAll = Boolean(args.messages?.active)
      if (includeAll && messageCount > OPENCODE_CAPTURE_RECORD_LIMIT) {
        throw new Error('Orca journal exceeds capture limits; no partial read was published')
      }
      const location = asRecord(parsedRecord.location)
      const options = asRecord(parsedRecord.options)
      const lastActivity = Number(header.last_activity_at ?? 0)
      const updatedAtMs = Math.max(
        Number.isFinite(lastActivity) ? lastActivity : 0,
        Number(parsedRecord.updatedAt ?? 0) || 0,
        Number(parsedRecord.createdAt ?? 0) || 0
      )
      const lastSequence = Math.max(0, Number(header.last_sequence ?? 0))
      const accumulator = createAccumulator({
        agent: provider,
        file: {
          path: buildOrcaJournalSessionPath(args.dbPath, args.orcaSessionId),
          mtimeMs: updatedAtMs,
          modifiedAt: new Date(updatedAtMs).toISOString(),
          sizeBytes: lastSequence
        },
        sessionId: extractString(header.adopted_native_id) ?? args.orcaSessionId,
        messages: args.messages
      })
      accumulator.cwd = resolveOrcaJournalRecordCwd(
        extractString(parsedRecord.launchDirectory),
        extractString(location?.workspaceId),
        extractString(location?.workspaceKind),
        args.folderWorkspacePathsById
      )
      accumulator.title = normalizeTitleText(extractString(parsedRecord.conversationName) ?? '')
      accumulator.model = extractString(options?.model)
      accumulator.messageCount = messageCount
      updateTimeline(accumulator, parsedRecord.createdAt)
      updateTimeline(accumulator, updatedAtMs)

      const hasTailTable = tableExists(db, 'journal_text_tail')
      const decodeRow = (payloadJson: unknown): DecodedSessionMessage | null =>
        decodeStoredJournalMessage(db, hasTailTable, args.orcaSessionId, epoch, payloadJson)

      if (includeAll) {
        const rows = db
          .prepare(
            `SELECT payload_json FROM journal_items WHERE ${VISIBLE_MESSAGE_WHERE}
             ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT ?`
          )
          .all(args.orcaSessionId, epoch, OPENCODE_CAPTURE_RECORD_LIMIT)
        for (const row of rows) {
          const decoded = decodeRow(asRecord(row)?.payload_json)
          if (!decoded) {
            continue
          }
          if (decoded.role === 'user' && !accumulator.title) {
            accumulator.title = normalizeTitleText(decodedTextParts(decoded).join('\n'))
          }
          addDecodedSessionMessage(accumulator, decoded)
        }
      } else {
        const fullPrompt = shouldCaptureFullFirstUserPrompt()
        if (!accumulator.title || fullPrompt) {
          const userRows = db
            .prepare(
              `SELECT payload_json FROM journal_items
               WHERE session_id = ? AND epoch = ? AND hidden = 0 AND root = 1
                 AND kind = 'message' AND message_role = 'user'
               ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT 5`
            )
            .all(args.orcaSessionId, epoch)
          for (const row of userRows) {
            const decoded = decodeRow(asRecord(row)?.payload_json)
            const parts = decoded ? decodedTextParts(decoded) : []
            if (parts.some((part) => part.trim())) {
              const joined = parts.join('\n')
              accumulator.title ??= normalizeTitleText(joined)
              if (fullPrompt) {
                accumulator.firstUserPrompt = extractFullFirstUserPromptText(joined)
              }
              break
            }
          }
        }
        const tailRows = db
          .prepare(
            `SELECT payload_json FROM journal_items WHERE ${VISIBLE_MESSAGE_WHERE}
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`
          )
          .all(args.orcaSessionId, epoch, PREVIEW_TURNS)
        if (messageCount > tailRows.length) {
          accumulator.previewMessagesTruncated = true
        }
        for (const row of tailRows.toReversed()) {
          const decoded = decodeRow(asRecord(row)?.payload_json)
          if (decoded) {
            addDecodedSessionMessage(accumulator, decoded, { seedFirstUserPrompt: false })
          }
        }
      }
      const session = finalizeSession(accumulator, args.platform)
      return session && { ...session, resumeCommand: '' }
    }
  })
}

export async function parseOrcaJournalSession(args: {
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  messages?: TranscriptMessageSink
  signal?: AbortSignal
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}): Promise<AiVaultSession | null> {
  throwIfAiVaultScanCancelled(args.signal)
  if (!args.messages?.active) {
    return readOrcaJournalSessionSync(args)
  }
  const { result, messages } = captureWithTextBudget('Orca journal', (sink) =>
    readOrcaJournalSessionSync({ ...args, messages: sink })
  )
  for (const message of messages) {
    throwIfAiVaultScanCancelled(args.signal)
    args.messages.push(message)
    await waitForAiVaultScan(args.messages.drain?.() ?? Promise.resolve(), args.signal)
  }
  throwIfAiVaultScanCancelled(args.signal)
  return result
}
