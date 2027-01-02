import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import { isOrcaJournalSessionPath } from '#shared/ai-vault/session-display/orca-journal-session-path'
import type { SessionDiscoveryStatCache } from '../../discovery/session-discovery-stat-cache'
import type {
  FileWithMtime,
  SessionFileChoice,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { observeChunkedLogsDir } from './antigravity-chunk-discovery'
import {
  ANTIGRAVITY_FULL_TRANSCRIPT_FILE,
  ANTIGRAVITY_TRANSCRIPT_FILE,
  antigravityLogsDirFromTranscriptPath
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
  return candidate.agent === 'antigravity' && !isOrcaJournalSessionPath(candidate.file.path)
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
