import type { Dirent } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  wslGatedLstat,
  wslGatedReaddir
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import type { FileWithMtime, SessionFileDiscovery } from '../../session-scanner-types'
import {
  ANTIGRAVITY_CHUNK_KINDS,
  antigravityLogsDirFromTranscriptPath,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName,
  isAntigravityChunkTranscriptPath,
  isAntigravityFullTranscriptPath
} from './session-scanner-antigravity-paths'

const CHUNK_DISCOVERY_CONCURRENCY = 4

function transcriptDirectory(file: FileWithMtime): string {
  return (
    antigravityLogsDirFromTranscriptPath(file.path) ??
    file.path
      .split(/[\\/]+/)
      .slice(0, -1)
      .join('/')
  )
}

/** Keep the file's own stat intact; alias recency only drives discovery/cutoff. */
export function prioritizeAntigravityTranscriptCandidates<T extends { file: FileWithMtime }>(
  candidates: T[],
  isAntigravity: (candidate: T) => boolean
): T[] {
  const newest = new Map<string, number>()
  for (const candidate of candidates) {
    if (isAntigravity(candidate)) {
      const key = transcriptDirectory(candidate.file)
      newest.set(key, Math.max(newest.get(key) ?? 0, candidate.file.mtimeMs))
    }
  }
  return candidates
    .map((candidate) =>
      isAntigravity(candidate)
        ? {
            ...candidate,
            file: {
              ...candidate.file,
              aliasMtimeMs: newest.get(transcriptDirectory(candidate.file))
            }
          }
        : candidate
    )
    .sort((left, right) => {
      const difference = (candidateFileTime(right.file) ?? 0) - (candidateFileTime(left.file) ?? 0)
      if (difference !== 0) {
        return difference
      }
      if (
        isAntigravity(left) &&
        isAntigravity(right) &&
        transcriptDirectory(left.file) === transcriptDirectory(right.file)
      ) {
        return (
          Number(isAntigravityFullTranscriptPath(right.file.path)) -
          Number(isAntigravityFullTranscriptPath(left.file.path))
        )
      }
      return 0
    })
}

export function candidateFileTime(file: FileWithMtime | undefined): number | undefined {
  return file?.aliasMtimeMs ?? file?.mtimeMs
}

/** Record `logs/` directories that lack monolithic transcripts so only those inspect `chunks/`. */
export function recordChunkOnlyAntigravityLogsDir(
  logsDirs: string[],
  brainDir: string,
  dirPath: string,
  entries: readonly Dirent[]
): void {
  if (basename(dirPath) !== 'logs') {
    return
  }
  const systemDir = dirname(dirPath)
  const conversationDir = dirname(systemDir)
  if (
    basename(systemDir) !== '.system_generated' ||
    dirPath !== join(brainDir, basename(conversationDir), '.system_generated', 'logs')
  ) {
    return
  }
  let hasMonolithic = false
  let hasChunksDir = false
  for (const entry of entries) {
    if (
      entry.isFile() &&
      (entry.name === 'transcript.jsonl' || entry.name === 'transcript_full.jsonl')
    ) {
      hasMonolithic = true
      break
    }
    if (entry.isDirectory() && entry.name === 'chunks') {
      hasChunksDir = true
    }
  }
  if (!hasMonolithic && hasChunksDir) {
    logsDirs.push(dirPath)
  }
}

/** Discover chunk-only Antigravity conversations (e.g. Desktop/IDE `chunks/transcript/*.jsonl`). */
export async function appendChunkedAntigravityTranscripts(
  discovery: SessionFileDiscovery,
  chunkOnlyLogsDirs: readonly string[],
  limit: number,
  keepScopeFiles: boolean,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<SessionFileDiscovery> {
  if (chunkOnlyLogsDirs.length === 0) {
    return discovery
  }
  const observed = await mapWithConcurrency(
    chunkOnlyLogsDirs,
    CHUNK_DISCOVERY_CONCURRENCY,
    (logsDir) => observeChunkedLogsDir(logsDir, issues, signal)
  )
  const chunkFiles = observed.filter((file): file is FileWithMtime => file !== null)
  if (chunkFiles.length === 0) {
    return discovery
  }
  const all = [...discovery.files, ...(discovery.scopeFiles ?? []), ...chunkFiles].sort(
    (left, right) => right.mtimeMs - left.mtimeMs
  )
  if (!Number.isFinite(limit)) {
    return { ...discovery, files: all }
  }
  return {
    ...discovery,
    files: all.slice(0, limit),
    ...(keepScopeFiles ? { scopeFiles: all.slice(limit) } : {})
  }
}

async function observeChunkedLogsDir(
  logsDir: string,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<FileWithMtime | null> {
  let emptyFallback: FileWithMtime | null = null
  for (const kind of ANTIGRAVITY_CHUNK_KINDS) {
    throwIfAiVaultScanCancelled(signal)
    const dir = join(logsDir, 'chunks', kind)
    const observed = await observeChunkSeries(dir, issues, signal)
    if (!observed) {
      continue
    }
    if ((observed.sizeBytes ?? 0) > 0) {
      return observed
    }
    emptyFallback ??= observed
  }
  return emptyFallback
}

async function observeChunkSeries(
  seriesDir: string,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<FileWithMtime | null> {
  let entries: Dirent[]
  try {
    entries = await wslGatedReaddir(seriesDir, 'scan', signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof WslTranscriptFsError) {
      recordSessionScanIssue(issues, {
        agent: 'antigravity',
        path: seriesDir,
        ...scanIssueTextFromError(error)
      })
    }
    return null
  }
  const names = entries
    .filter((entry) => entry.isFile() && isAntigravityChunkFileName(entry.name))
    .map((entry) => entry.name)
    .sort(compareAntigravityChunkFileNames)
  if (names.length === 0) {
    return null
  }
  let anchor: { path: string; dev: number; ino: number; nlink: number } | null = null
  let maxMtimeMs = Number.NEGATIVE_INFINITY
  let totalBytes = 0
  for (const name of names) {
    throwIfAiVaultScanCancelled(signal)
    const chunkPath = join(seriesDir, name)
    try {
      const stat = await wslGatedLstat(chunkPath, 'scan', signal)
      if (!stat.isFile()) {
        continue
      }
      anchor ??= { path: chunkPath, dev: stat.dev, ino: stat.ino, nlink: stat.nlink }
      maxMtimeMs = Math.max(maxMtimeMs, stat.mtimeMs)
      totalBytes += stat.size
    } catch (error) {
      throwIfAiVaultScanCancelled(signal)
      if (error instanceof WslTranscriptFsError) {
        recordSessionScanIssue(issues, {
          agent: 'antigravity',
          path: chunkPath,
          ...scanIssueTextFromError(error)
        })
        return null
      }
    }
  }
  if (!anchor || !Number.isFinite(maxMtimeMs)) {
    return null
  }
  return {
    path: anchor.path,
    mtimeMs: maxMtimeMs,
    modifiedAt: new Date(maxMtimeMs).toISOString(),
    sizeBytes: totalBytes,
    dev: anchor.dev,
    ino: anchor.ino,
    nlink: anchor.nlink
  }
}

/** The recency cap may retain a newer compact file but omit its older full sibling. */
export async function completeAntigravityTranscriptPairs(
  discovery: SessionFileDiscovery,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery> {
  const files = new Map(discovery.files.map((file) => [file.path, file]))
  for (const file of discovery.files) {
    if (isAntigravityChunkTranscriptPath(file.path)) {
      continue
    }
    const sibling = join(
      dirname(file.path),
      file.path.endsWith('transcript_full.jsonl') ? 'transcript.jsonl' : 'transcript_full.jsonl'
    )
    if (files.has(sibling)) {
      continue
    }
    try {
      const observed = await wslGatedLstat(sibling, 'scan')
      if (observed.isFile()) {
        files.set(sibling, {
          path: sibling,
          mtimeMs: observed.mtimeMs,
          modifiedAt: new Date(observed.mtimeMs).toISOString(),
          sizeBytes: observed.size,
          dev: observed.dev,
          ino: observed.ino,
          nlink: observed.nlink
        })
      }
    } catch (error) {
      if (error instanceof WslTranscriptFsError) {
        recordSessionScanIssue(issues, {
          agent: 'antigravity',
          path: sibling,
          ...scanIssueTextFromError(error)
        })
      }
    }
  }
  return { ...discovery, files: [...files.values()] }
}
