import type { Dirent } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { wslGatedLstat } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { isTopoJournalSessionPath } from '../../../../shared/ai-vault/session-display/topo-journal-session-path'
import type { SessionDiscoveryStatCache } from '../../discovery/session-discovery-stat-cache'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import type {
  FileWithMtime,
  SessionFileChoice,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { observeChunkedLogsDir } from './antigravity-chunk-discovery'
import {
  ANTIGRAVITY_FULL_TRANSCRIPT_FILE,
  ANTIGRAVITY_TRANSCRIPT_FILE,
  antigravityLogsDirFromTranscriptPath,
  isAntigravityChunkTranscriptPath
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

function isExternalAntigravityCandidate(candidate: SessionFileChoice): boolean {
  return candidate.agent === 'antigravity' && !isTopoJournalSessionPath(candidate.file.path)
}

/** Keep the file's own stat intact; alias recency only drives discovery/cutoff. */
function sortByAntigravityAliasRecency(candidates: SessionFileChoice[]): SessionFileChoice[] {
  const newest = new Map<string, number>()
  for (const candidate of candidates) {
    if (isExternalAntigravityCandidate(candidate)) {
      const key = transcriptDirectory(candidate.file)
      newest.set(key, Math.max(newest.get(key) ?? 0, candidate.file.mtimeMs))
    }
  }
  return candidates
    .map((candidate) =>
      isExternalAntigravityCandidate(candidate)
        ? {
            ...candidate,
            file: {
              ...candidate.file,
              aliasMtimeMs: newest.get(transcriptDirectory(candidate.file))
            }
          }
        : candidate
    )
    .sort(
      (left, right) => (candidateFileTime(right.file) ?? 0) - (candidateFileTime(left.file) ?? 0)
    )
}

/**
 * Monolithic transcripts sit directly in `logs/`, while a chunk series anchor sits in
 * `logs/chunks/<kind>/`, so the parent directory keys the pair and never joins a chunk anchor to a
 * monolithic file. A suffix check, because the segment-splitting helpers cost ~25x more.
 */
function monolithicTranscriptLogsDir(path: string): string | null {
  const nameLength = path.endsWith(ANTIGRAVITY_FULL_TRANSCRIPT_FILE)
    ? ANTIGRAVITY_FULL_TRANSCRIPT_FILE.length
    : path.endsWith(ANTIGRAVITY_TRANSCRIPT_FILE)
      ? ANTIGRAVITY_TRANSCRIPT_FILE.length
      : 0
  const separator = path[path.length - nameLength - 1]
  return nameLength > 0 && (separator === '/' || separator === '\\')
    ? path.slice(0, -nameLength - 1)
    : null
}

/** Orders by alias recency, then keeps one choice per logs dir: the full transcript first, its compact sibling as the fallback. */
export function pairAntigravityTranscriptCandidates(
  candidates: SessionFileChoice[]
): SessionFileChoice[] {
  const indexByLogsDir = new Map<string, number>()
  const paired: SessionFileChoice[] = []
  for (const choice of sortByAntigravityAliasRecency(candidates)) {
    const logsDir =
      choice.agent === 'antigravity' ? monolithicTranscriptLogsDir(choice.file.path) : null
    if (logsDir === null) {
      paired.push(choice)
      continue
    }
    const index = indexByLogsDir.get(logsDir)
    if (index === undefined) {
      indexByLogsDir.set(logsDir, paired.length)
      paired.push(choice)
      continue
    }
    indexByLogsDir.delete(logsDir)
    const first = paired[index]
    const alternatives = choice.file.path.endsWith(ANTIGRAVITY_FULL_TRANSCRIPT_FILE)
      ? [choice, first]
      : [first, choice]
    paired[index] = { ...alternatives[0], alternatives }
  }
  return paired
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
  signal?: AbortSignal,
  statCache?: SessionDiscoveryStatCache,
  onObserved?: (logsDir: string) => void
): Promise<SessionFileDiscovery> {
  if (chunkOnlyLogsDirs.length === 0) {
    return discovery
  }
  const observed = await mapWithConcurrency(
    chunkOnlyLogsDirs,
    CHUNK_DISCOVERY_CONCURRENCY,
    async (logsDir) => {
      const file = await observeChunkedLogsDir(logsDir, issues, statCache, signal)
      if (file) {
        onObserved?.(logsDir)
      }
      return file
    }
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
