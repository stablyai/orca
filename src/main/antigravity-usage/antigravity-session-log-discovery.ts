import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  ANTIGRAVITY_CHUNK_KINDS,
  ANTIGRAVITY_FULL_TRANSCRIPT_FILE,
  ANTIGRAVITY_TRANSCRIPT_FILE,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName
} from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import {
  openAntigravitySummaryDb,
  queryAntigravitySummaryWorkspaces
} from '../ai-vault/scanners/antigravity/session-scanner-antigravity-summaries-db-query'

export type AntigravityTranscriptRef = {
  path: string
  conversationId: string
  summaryDbPath: string
}

export type AntigravityDiscoveryRoots = {
  cliBrainDir?: string
  sessionSlotsDirs?: string[]
}

export function resolveDefaultAntigravityCliBrainDir(home = homedir()): string {
  return join(home, '.gemini', 'antigravity-cli', 'brain')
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
      const opened = openAntigravitySummaryDb(dbPath)
      if (!opened) {
        continue
      }
      try {
        const pairs = queryAntigravitySummaryWorkspaces(opened, [...ids])
        if (!pairs) {
          continue
        }
        for (const [conversationId, workspacePath] of pairs) {
          if (!cwdByConversationId.has(conversationId)) {
            cwdByConversationId.set(conversationId, workspacePath)
          }
        }
      } finally {
        opened.close()
      }
    } catch {
      // Missing or locked conversation_summaries.db falls back to unscoped attribution.
    }
  }
  return cwdByConversationId
}
