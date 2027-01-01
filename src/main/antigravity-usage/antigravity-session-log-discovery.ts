import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isFileMissing } from '#shared/errors/errno-code'
import { columnExists, tableExists } from '../sqlite/sqlite-schema-probes'
import Database from '../sqlite/sync-database'

const ANTIGRAVITY_TRANSCRIPT_FILE = 'transcript.jsonl'
const ANTIGRAVITY_FULL_TRANSCRIPT_FILE = 'transcript_full.jsonl'
const ANTIGRAVITY_CHUNK_KINDS = ['transcript_full', 'transcript'] as const
const SUMMARY_TABLE = 'conversation_summaries'
const ID_QUERY_CHUNK = 200
const chunkNameCollator = new Intl.Collator('en', { numeric: true })

export type AntigravityTranscriptRef = {
  path: string
  conversationId: string
  summaryDbPath: string
}

export type AntigravityDiscoveryRoots = {
  cliBrainDir?: string
  sessionSlotsDirs?: string[]
}

function resolveDefaultAntigravityCliBrainDir(home = homedir()): string {
  return join(home, '.gemini', 'antigravity-cli', 'brain')
}

function isAntigravityChunkFileName(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.endsWith('.jsonl') && lower.length > '.jsonl'.length
}

function compareAntigravityChunkFileNames(left: string, right: string): number {
  return chunkNameCollator.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0)
}

async function listSubdirectories(
  dirPath: string,
  options: { reportUnreadable?: boolean } = {}
): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (error) {
    if (options.reportUnreadable && !isFileMissing(error)) {
      throw error
    }
    return []
  }
}

async function listDirectoryFileNames(dirPath: string): Promise<Set<string>> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    return new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name))
  } catch {
    return new Set()
  }
}

async function collectBrainDirTranscripts(
  brainDir: string,
  logs: AntigravityTranscriptRef[]
): Promise<void> {
  const summaryDbPath = join(dirname(brainDir), 'conversation_summaries.db')
  const conversationIds = await listSubdirectories(brainDir, { reportUnreadable: true })
  for (const conversationId of conversationIds) {
    const logsDir = join(brainDir, conversationId, '.system_generated', 'logs')
    const fileNames = await listDirectoryFileNames(logsDir)
    let hasMonolithic = false
    if (fileNames.has(ANTIGRAVITY_TRANSCRIPT_FILE)) {
      logs.push({
        path: join(logsDir, ANTIGRAVITY_TRANSCRIPT_FILE),
        conversationId,
        summaryDbPath
      })
      hasMonolithic = true
    }
    if (fileNames.has(ANTIGRAVITY_FULL_TRANSCRIPT_FILE)) {
      logs.push({
        path: join(logsDir, ANTIGRAVITY_FULL_TRANSCRIPT_FILE),
        conversationId,
        summaryDbPath
      })
      hasMonolithic = true
    }
    if (hasMonolithic) {
      continue
    }
    for (const kind of ANTIGRAVITY_CHUNK_KINDS) {
      const chunkDir = join(logsDir, 'chunks', kind)
      const chunkFiles = [...(await listDirectoryFileNames(chunkDir))]
        .filter(isAntigravityChunkFileName)
        .sort(compareAntigravityChunkFileNames)
      for (const fileName of chunkFiles) {
        logs.push({
          path: join(chunkDir, fileName),
          conversationId,
          summaryDbPath
        })
      }
    }
  }
}

/** Discover Antigravity CLI and Orca agy-sessions transcripts (excluding IDE and WSL roots). */
export async function listAntigravityTranscriptFiles(
  roots: AntigravityDiscoveryRoots = {}
): Promise<AntigravityTranscriptRef[]> {
  const logs: AntigravityTranscriptRef[] = []
  const cliBrainDir = roots.cliBrainDir ?? resolveDefaultAntigravityCliBrainDir()
  await collectBrainDirTranscripts(cliBrainDir, logs)

  for (const slotsDir of roots.sessionSlotsDirs ?? []) {
    for (const slot of await listSubdirectories(slotsDir)) {
      await collectBrainDirTranscripts(join(slotsDir, slot, 'brain'), logs)
    }
  }
  return logs
}

function parseWorkspaceUriPath(rawUris: string | null): string | null {
  if (!rawUris) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawUris)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) {
    return null
  }
  for (const entry of parsed) {
    if (typeof entry !== 'string' || !entry) {
      continue
    }
    if (entry.startsWith('file://')) {
      try {
        return fileURLToPath(entry)
      } catch {
        continue
      }
    }
    if (entry.startsWith('/') || /^[A-Za-z]:[/\\]/.test(entry)) {
      return entry
    }
  }
  return null
}

export async function resolveAntigravityConversationCwds(
  refs: readonly AntigravityTranscriptRef[]
): Promise<Map<string, string>> {
  const idsByDbPath = new Map<string, Set<string>>()
  for (const ref of refs) {
    let ids = idsByDbPath.get(ref.summaryDbPath)
    if (!ids) {
      ids = new Set()
      idsByDbPath.set(ref.summaryDbPath, ids)
    }
    ids.add(ref.conversationId)
  }

  const cwdByConversationId = new Map<string, string>()
  for (const [dbPath, ids] of idsByDbPath) {
    try {
      const db = new Database(dbPath, { readonly: true, fileMustExist: true })
      try {
        if (
          !tableExists(db, SUMMARY_TABLE) ||
          !columnExists(db, SUMMARY_TABLE, 'conversation_id') ||
          !columnExists(db, SUMMARY_TABLE, 'workspace_uris')
        ) {
          continue
        }
        const hasParent = columnExists(db, SUMMARY_TABLE, 'parent_conversation_id')
        const selectColumns = hasParent
          ? 'conversation_id, workspace_uris, parent_conversation_id'
          : 'conversation_id, workspace_uris'
        const parentById = new Map<string, string>()
        const visited = new Set<string>()
        let frontier = [...ids].filter((id) => !cwdByConversationId.has(id))

        for (let hop = 0; hop <= 16 && frontier.length > 0; hop++) {
          const nextFrontier = new Set<string>()
          for (let offset = 0; offset < frontier.length; offset += ID_QUERY_CHUNK) {
            const chunk = frontier.slice(offset, offset + ID_QUERY_CHUNK)
            for (const id of chunk) {
              visited.add(id)
            }
            const placeholders = chunk.map(() => '?').join(', ')
            const rows = db
              .prepare(
                `SELECT ${selectColumns} FROM ${SUMMARY_TABLE} WHERE conversation_id IN (${placeholders})`
              )
              .all(...chunk)
            for (const row of rows) {
              if (typeof row !== 'object' || row === null) {
                continue
              }
              const conversationId =
                'conversation_id' in row && typeof row.conversation_id === 'string'
                  ? row.conversation_id
                  : null
              if (!conversationId || cwdByConversationId.has(conversationId)) {
                continue
              }
              const rawUris =
                'workspace_uris' in row && typeof row.workspace_uris === 'string'
                  ? row.workspace_uris
                  : null
              const workspacePath = parseWorkspaceUriPath(rawUris)
              if (workspacePath) {
                cwdByConversationId.set(conversationId, workspacePath)
                continue
              }
              if (
                hasParent &&
                'parent_conversation_id' in row &&
                typeof row.parent_conversation_id === 'string' &&
                row.parent_conversation_id &&
                !parentById.has(conversationId)
              ) {
                parentById.set(conversationId, row.parent_conversation_id)
                if (
                  !cwdByConversationId.has(row.parent_conversation_id) &&
                  !visited.has(row.parent_conversation_id)
                ) {
                  nextFrontier.add(row.parent_conversation_id)
                }
              }
            }
          }
          frontier = [...nextFrontier]
        }

        // Propagate resolved ancestor workspace_uris down to child conversations.
        for (const childId of ids) {
          if (cwdByConversationId.has(childId)) {
            continue
          }
          let cursor: string | undefined = parentById.get(childId)
          const chainVisited = new Set<string>([childId])
          while (cursor && !chainVisited.has(cursor)) {
            const resolved = cwdByConversationId.get(cursor)
            if (resolved) {
              cwdByConversationId.set(childId, resolved)
              break
            }
            chainVisited.add(cursor)
            cursor = parentById.get(cursor)
          }
        }
      } finally {
        db.close()
      }
    } catch {
      // Missing or locked conversation_summaries.db falls back to unscoped attribution.
    }
  }
  return cwdByConversationId
}
