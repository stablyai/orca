import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from '../sqlite/sync-database'
import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'

export type AntigravityConversationAttribution = {
  cwd: string | null
  rootSessionId: string
}

export type AntigravityWorkspaceIndex = {
  resolve(conversationId: string): AntigravityConversationAttribution
}

function parseWorkspaceUri(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.startsWith('file://')) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      return null
    }
  }
  return trimmed
}

function extractFirstWorkspacePath(rawUris: unknown): string | null {
  if (typeof rawUris !== 'string' || !rawUris.trim()) {
    return null
  }
  const trimmed = rawUris.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') {
            const path = parseWorkspaceUri(item)
            if (path) {
              return path
            }
          }
        }
      }
      return null
    } catch {
      return null
    }
  }
  return parseWorkspaceUri(trimmed)
}

function readSummariesDatabase(
  dbPath: string,
  cwdByConversation: Map<string, string>,
  parentByConversation: Map<string, string>
): void {
  if (!existsSync(dbPath)) {
    return
  }
  let db: Database | null = null
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 100 })
    db.pragma('query_only = ON')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sqlite_master name column is text.
    const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string
    }[]
    const tables = new Set(tableRows.map((row) => row.name))

    if (tables.has('conversation_summaries')) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PRAGMA table_info returns column names in name.
      const columnRows = db.prepare('PRAGMA table_info(conversation_summaries)').all() as {
        name: string
      }[]
      const columns = new Set(columnRows.map((col) => col.name))
      if (columns.has('conversation_id') && columns.has('workspace_uris')) {
        const hasParentCol = columns.has('parent_conversation_id')
        const sql = hasParentCol
          ? 'SELECT conversation_id, workspace_uris, parent_conversation_id FROM conversation_summaries'
          : 'SELECT conversation_id, workspace_uris FROM conversation_summaries'
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Selected text columns from conversation_summaries.
        const rows = db.prepare(sql).all() as {
          conversation_id: unknown
          workspace_uris: unknown
          parent_conversation_id?: unknown
        }[]
        for (const row of rows) {
          if (typeof row.conversation_id !== 'string' || !row.conversation_id) {
            continue
          }
          const cwd = extractFirstWorkspacePath(row.workspace_uris)
          if (cwd && !cwdByConversation.has(row.conversation_id)) {
            cwdByConversation.set(row.conversation_id, cwd)
          }
          if (
            typeof row.parent_conversation_id === 'string' &&
            row.parent_conversation_id.trim() &&
            !parentByConversation.has(row.conversation_id)
          ) {
            parentByConversation.set(row.conversation_id, row.parent_conversation_id.trim())
          }
        }
      }
    }

    if (tables.has('conversation_parents')) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Selected text columns from conversation_parents.
      const rows = db
        .prepare('SELECT conversation_id, parent_id FROM conversation_parents')
        .all() as { conversation_id: unknown; parent_id: unknown }[]
      for (const row of rows) {
        if (
          typeof row.conversation_id === 'string' &&
          row.conversation_id &&
          typeof row.parent_id === 'string' &&
          row.parent_id.trim() &&
          !parentByConversation.has(row.conversation_id)
        ) {
          parentByConversation.set(row.conversation_id, row.parent_id.trim())
        }
      }
    }
  } catch {
    // Missing or busy summary index falls back cleanly to history.jsonl / unscoped attribution.
  } finally {
    db?.close()
  }
}

async function readHistoryJsonl(
  historyPath: string,
  cwdByConversation: Map<string, string>
): Promise<void> {
  if (!existsSync(historyPath)) {
    return
  }
  try {
    for await (const { line } of readJsonlLinesFromOffset(historyPath, 0)) {
      if (!line.includes('conversation') && !line.includes('workspace') && !line.includes('cwd')) {
        continue
      }
      let parsed: Record<string, unknown>
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Validated per property below.
        parsed = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      const id =
        typeof parsed.conversationId === 'string'
          ? parsed.conversationId
          : typeof parsed.conversation_id === 'string'
            ? parsed.conversation_id
            : null
      if (!id || cwdByConversation.has(id)) {
        continue
      }
      const cwd =
        (typeof parsed.cwd === 'string' ? parseWorkspaceUri(parsed.cwd) : null) ??
        (typeof parsed.workspace === 'string' ? parseWorkspaceUri(parsed.workspace) : null) ??
        (typeof parsed.workspace_uri === 'string' ? parseWorkspaceUri(parsed.workspace_uri) : null)
      if (cwd) {
        cwdByConversation.set(id, cwd)
      }
    }
  } catch {
    // Ignore unreadable optional history.jsonl files.
  }
}

export async function buildAntigravityWorkspaceIndex(
  dataRoots: readonly string[]
): Promise<AntigravityWorkspaceIndex> {
  const cwdByConversation = new Map<string, string>()
  const parentByConversation = new Map<string, string>()

  for (const root of dataRoots) {
    readSummariesDatabase(
      join(root, 'conversation_summaries.db'),
      cwdByConversation,
      parentByConversation
    )
    await readHistoryJsonl(join(root, 'history.jsonl'), cwdByConversation)
  }

  return {
    resolve(conversationId: string): AntigravityConversationAttribution {
      let current = conversationId
      let resolvedCwd = cwdByConversation.get(conversationId) ?? null
      const visited = new Set<string>([conversationId])

      while (true) {
        const parent = parentByConversation.get(current)
        if (!parent || visited.has(parent)) {
          break
        }
        visited.add(parent)
        current = parent
        resolvedCwd ??= cwdByConversation.get(current) ?? null
      }

      return {
        cwd: resolvedCwd,
        rootSessionId: current
      }
    }
  }
}
