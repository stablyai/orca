// Pure table metadata, row codecs, and attachment-path rewriters shared between main and SQL workers.

import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStoreRowWrites } from './journal-writer-store-row-changes'

/** Tables in agent-session-domain.db preserved per migrated bot chat session. */
export const JOURNAL_BOT_MIGRATION_SESSION_TABLES = [
  'agent_session_tabs',
  'agent_session_background',
  'agent_session_attachment_claims',
  'journal_chat_state',
  'journal_queue_clear_members',
  'journal_items',
  'journal_outline_cache',
  'journal_text_tail',
  'journal_item_subagent_names',
  'journal_item_tombstones',
  'journal_removed_turns',
  'journal_item_aliases',
  'journal_submission_attempts',
  'journal_send_receipts',
  'journal_settlements',
  'journal_input_end_observations',
  'journal_provider_activity',
  'journal_events'
] as const

export type JournalBotMigrationTableName = (typeof JOURNAL_BOT_MIGRATION_SESSION_TABLES)[number]

export type JournalBotMigrationRow = Record<string, string | number | Uint8Array | null>

export type JournalBotMigrationBundle = {
  records: { sessionId: string; recordJson: string }[]
  tables: Partial<Record<JournalBotMigrationTableName, JournalBotMigrationRow[]>>
  attachmentUploadIds: string[]
  sourceAttachmentRoot: string
}

export type JournalBotMigrationImportInput = {
  bundle: JournalBotMigrationBundle
  moveId: string
  movedAt: number
  sourceComputerName: string
  sourceHomeFolderWorkspaceId: string
  destinationHomeFolderWorkspaceId: string
  destinationHomePath: string
  workspaceIdMap: Readonly<Record<string, string>>
  workspaceKindMap?: Readonly<Record<string, AgentSessionRecord['location']['workspaceKind']>>
  destinationAttachmentRoot: string
  preallocatedChatIdMap?: Readonly<Record<string, string>>
}

export type JournalBotMigrationImportResult = {
  chatIdMap: Record<string, string>
  collidingChatIds: string[]
  importedSessionIds: string[]
  writes: AgentSessionStoreRowWrites
}

export function normalizeBundleRowValue(value: unknown): string | number | Uint8Array | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return value
  }
  if (typeof value === 'bigint') {
    return Number(value)
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return value
  }
  return String(value)
}

export function encodeBundleRowsJson(rows: readonly JournalBotMigrationRow[]): unknown[] {
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, val]) => [
        key,
        val instanceof Uint8Array ? { __orcaBytesBase64: Buffer.from(val).toString('base64') } : val
      ])
    )
  )
}

export function decodeBundleRowsJson(rawRows: readonly unknown[]): JournalBotMigrationRow[] {
  return rawRows.map((entry) => {
    const obj = typeof entry === 'object' && entry !== null ? entry : {}
    return Object.fromEntries(
      Object.entries(obj).map(([key, val]) => {
        if (
          typeof val === 'object' &&
          val !== null &&
          '__orcaBytesBase64' in val &&
          typeof val.__orcaBytesBase64 === 'string'
        ) {
          return [key, Buffer.from(val.__orcaBytesBase64, 'base64')]
        }
        return [key, normalizeBundleRowValue(val)]
      })
    )
  })
}

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function rewriteRawAttachmentString(
  value: string,
  sourceAttachmentRoot: string,
  destinationAttachmentRoot: string
): string {
  if (!value.includes('agent-session-attachments')) {
    return value
  }
  const normalizedSource = sourceAttachmentRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalizedDest = destinationAttachmentRoot.replace(/[\\/]+$/, '')
  if (!normalizedSource || !normalizedDest || normalizedSource === normalizedDest) {
    return value
  }
  const destSep = normalizedDest.includes('\\') || /^[A-Za-z]:/.test(normalizedDest) ? '\\' : '/'
  const prefixBody = normalizedSource.split('/').map(escapeRegexLiteral).join('[\\\\/]')
  const fullPathMatch = new RegExp(`^${prefixBody}([\\\\/].*)?$`).exec(value)
  if (fullPathMatch) {
    const rest = fullPathMatch[1]
    return rest ? `${normalizedDest}${rest.replace(/[\\/]+/g, destSep)}` : normalizedDest
  }
  const embeddedPattern = new RegExp(
    `${prefixBody}(?:([\\\\/])([^\\\\/\\s"'\`<>]+)(?:[\\\\/]([^\\s"'\`<>]+))?)?`,
    'g'
  )
  return value.replace(embeddedPattern, (_m, sep?: string, seg1?: string, seg2?: string) => {
    if (!sep) {
      return normalizedDest
    }
    if (!seg1) {
      return `${normalizedDest}${destSep}`
    }
    return seg2
      ? `${normalizedDest}${destSep}${seg1}${destSep}${seg2.replace(/[\\/]+/g, destSep)}`
      : `${normalizedDest}${destSep}${seg1}`
  })
}

function rewriteJsonValueStrings(
  value: unknown,
  sourceAttachmentRoot: string,
  destinationAttachmentRoot: string
): unknown {
  if (typeof value === 'string') {
    return rewriteRawAttachmentString(value, sourceAttachmentRoot, destinationAttachmentRoot)
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      rewriteJsonValueStrings(item, sourceAttachmentRoot, destinationAttachmentRoot)
    )
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        rewriteJsonValueStrings(v, sourceAttachmentRoot, destinationAttachmentRoot)
      ])
    )
  }
  return value
}

export function rewriteAttachmentPathsInJsonText(
  jsonText: string,
  sourceAttachmentRoot: string,
  destinationAttachmentRoot: string
): string {
  if (!jsonText || !jsonText.includes('agent-session-attachments')) {
    return jsonText
  }
  const normalizedSource = sourceAttachmentRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalizedDest = destinationAttachmentRoot.replace(/[\\/]+$/, '')
  if (!normalizedSource || !normalizedDest || normalizedSource === normalizedDest) {
    return jsonText
  }
  try {
    const parsed: unknown = JSON.parse(jsonText)
    return JSON.stringify(rewriteJsonValueStrings(parsed, normalizedSource, normalizedDest))
  } catch {
    const jsonDest = JSON.stringify(normalizedDest).slice(1, -1)
    const escapedSourceFwd = escapeRegexLiteral(normalizedSource)
    const escapedSourceJsonBack = normalizedSource
      .split('/')
      .map(escapeRegexLiteral)
      .join('\\\\\\\\')
    return jsonText
      .replace(new RegExp(escapedSourceJsonBack, 'g'), jsonDest)
      .replace(new RegExp(escapedSourceFwd, 'g'), jsonDest)
  }
}
