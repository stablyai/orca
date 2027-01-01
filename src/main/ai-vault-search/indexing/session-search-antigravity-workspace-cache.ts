import { dirname, join } from 'node:path'
import { wslGatedStat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { throwIfAiVaultScanCancelled } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import {
  ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES,
  estimateAntigravityWorkspaceIndexBytes
} from '../../ai-vault/scanners/antigravity/antigravity-history-prompt'
import type { AntigravityWorkspaceIndexCache } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-history'
import {
  antigravityCachePath,
  antigravitySummariesDbPath
} from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-metadata'
import { antigravityConversationIdFromTranscriptPath } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import {
  physicalSessionCandidates,
  type SessionFileChoice
} from '../../ai-vault/session-scanner-types'
import type { SessionSearchFileRow } from '../storage/session-search-store-types'
import {
  MAX_PARTIAL_FAILURE_SWEEPS,
  type BackfillItem,
  type RootBackfillState
} from './session-search-antigravity-backfill-cursor'

const MAX_ROOT_MEMOS = 2_048
const MAX_PARSED_INDEX_BYTES = ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES

type WorkspaceIndex = Parameters<AntigravityWorkspaceIndexCache['set']>[2]

type CachedRootIndex = {
  fingerprint: string
  index: WorkspaceIndex
  bytes: number
}

/** Cross-pass cursors and root rotation for one Antigravity backfill. */
export class AntigravityBackfillProgress {
  private readonly roots = new Map<string, RootBackfillState>()
  private lastRootCursor: string | null = null
  private lastRetentionCutoff: number | null | undefined = undefined

  getBackfill(historyPath: string): RootBackfillState | undefined {
    const entry = this.roots.get(historyPath)
    if (entry) {
      this.roots.delete(historyPath)
      this.roots.set(historyPath, entry)
    }
    return entry
  }

  setBackfill(historyPath: string, state: RootBackfillState): void {
    this.roots.delete(historyPath)
    this.roots.set(historyPath, state)
    evictOldest(this.roots, MAX_ROOT_MEMOS)
  }

  deleteBackfill(historyPath: string): void {
    this.roots.delete(historyPath)
  }

  pruneBackfillRoots(activeRoots: ReadonlySet<string>): void {
    for (const historyPath of this.roots.keys()) {
      if (!activeRoots.has(historyPath)) {
        this.roots.delete(historyPath)
      }
    }
  }

  markBackfillIncomplete(historyPath: string, summaryFailed: boolean): void {
    const existing = this.roots.get(historyPath)
    if (!existing) {
      return
    }
    if (existing.fullComplete) {
      if (!summaryFailed && existing.partialFailureSweeps > MAX_PARTIAL_FAILURE_SWEEPS) {
        return
      }
      Object.assign(existing, {
        fullComplete: false,
        fullCursor: null,
        fullMaxCursor: null,
        fullWrapPending: false
      })
    } else if (summaryFailed) {
      existing.fullWrapPending = existing.fullCursor !== null
    }
    if (!summaryFailed) {
      existing.promptCheckedHistoryFingerprint = null
      existing.promptCheckedMaxCursor = null
    }
    existing.recentCheckedPaths.clear()
  }

  /** Rotate roots past lastRootCursor so a slow failing root never starves healthy siblings. */
  orderBackfillRoots(historyPaths: readonly string[]): string[] {
    if (historyPaths.length <= 1) {
      return [...historyPaths]
    }
    const sorted = [...historyPaths].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0
    )
    if (this.lastRootCursor === null) {
      return sorted
    }
    const firstAfter = sorted.findIndex((path) => path > this.lastRootCursor!)
    return firstAfter <= 0 ? sorted : [...sorted.slice(firstAfter), ...sorted.slice(0, firstAfter)]
  }

  noteBackfillRootAttempt(historyPath: string): void {
    this.lastRootCursor = historyPath
  }

  /** Drop completion memos if retention widens so newly eligible older rows are not skipped. */
  syncRetentionCutoff(cutoff: number | null): void {
    const prev = this.lastRetentionCutoff
    this.lastRetentionCutoff = cutoff
    if (prev !== undefined && prev !== null && (cutoff === null || cutoff < prev)) {
      this.roots.clear()
      this.lastRootCursor = null
    }
  }

  clear(): void {
    this.roots.clear()
    this.lastRootCursor = null
    this.lastRetentionCutoff = undefined
  }
}

/** Cross-pass caches for Antigravity workspace metadata indexes and backfill cursors. */
export class AntigravityWorkspaceSearchCache extends AntigravityBackfillProgress {
  readonly titleProgress = new AntigravityBackfillProgress()
  private readonly parsedIndexes = new Map<string, CachedRootIndex>()
  private parsedIndexBytes = 0

  readonly indexCache: AntigravityWorkspaceIndexCache = {
    get: (historyPath, fingerprint) => {
      const entry = this.parsedIndexes.get(historyPath)
      if (!entry || entry.fingerprint !== fingerprint) {
        return undefined
      }
      this.parsedIndexes.delete(historyPath)
      this.parsedIndexes.set(historyPath, entry)
      return entry.index
    },
    set: (historyPath, fingerprint, index) => {
      const existing = this.parsedIndexes.get(historyPath)
      if (existing) {
        this.parsedIndexes.delete(historyPath)
        this.parsedIndexBytes -= existing.bytes
      }
      const bytes = estimateAntigravityWorkspaceIndexBytes(index)
      if (bytes > MAX_PARSED_INDEX_BYTES) {
        return
      }
      this.parsedIndexes.set(historyPath, { fingerprint, index, bytes })
      this.parsedIndexBytes += bytes
      this.evictParsedIndexes()
    }
  }

  trimParsedIndexes(): void {
    this.parsedIndexes.clear()
    this.parsedIndexBytes = 0
  }

  override clear(): void {
    super.clear()
    this.titleProgress.clear()
    this.trimParsedIndexes()
  }

  private evictParsedIndexes(): void {
    while (this.parsedIndexBytes > MAX_PARSED_INDEX_BYTES) {
      const oldestKey = this.parsedIndexes.keys().next().value
      if (oldestKey === undefined) {
        break
      }
      const oldest = this.parsedIndexes.get(oldestKey)
      this.parsedIndexes.delete(oldestKey)
      if (oldest) {
        this.parsedIndexBytes -= oldest.bytes
      }
    }
  }
}

export async function antigravityMetadataFingerprint(
  historyPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  return statFingerprint(
    [
      historyPath,
      antigravityCachePath(historyPath, 'conversation_metadata.json'),
      antigravityCachePath(historyPath, 'projects.json'),
      antigravityCachePath(historyPath, 'last_conversations.json')
    ],
    undefined,
    signal
  )
}

export async function antigravityAcpWorkspaceFingerprint(
  historyPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  const conversationsDir = join(dirname(historyPath), 'conversations')
  const summariesDbPath = antigravitySummariesDbPath(historyPath)
  const walPath = `${summariesDbPath}-wal`
  return statFingerprint(
    [conversationsDir, summariesDbPath, walPath],
    walPath,
    signal,
    conversationsDir
  )
}

export async function antigravityWorkspaceFingerprint(
  historyPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  const summariesDbPath = antigravitySummariesDbPath(historyPath)
  const walPath = `${summariesDbPath}-wal`
  return statFingerprint(
    [
      historyPath,
      antigravityCachePath(historyPath, 'conversation_metadata.json'),
      antigravityCachePath(historyPath, 'projects.json'),
      antigravityCachePath(historyPath, 'last_conversations.json'),
      summariesDbPath,
      walPath
    ],
    walPath,
    signal
  )
}

export function isAllMissingFingerprint(fingerprint: string): boolean {
  return /^missing(?:\|missing)*$/.test(fingerprint)
}

export async function statFingerprint(
  paths: readonly string[],
  walPath: string | undefined,
  signal?: AbortSignal,
  dirPath?: string
): Promise<string | null> {
  try {
    const parts = await Promise.all(
      paths.map(async (path) => {
        try {
          const stats = await wslGatedStat(path, 'scan', signal)
          if (path === dirPath) {
            return stats.isDirectory() ? `dir:${stats.mtimeMs}:${stats.size}` : 'missing'
          }
          // Read-only WAL opens can create/remove a 0-byte -wal file; treat empty WAL as absent.
          if (!stats.isFile() || (path === walPath && stats.size === 0)) {
            return 'missing'
          }
          // Include file mode so chmod recovery on unreadable optional metadata invalidates the cache.
          return `${stats.mtimeMs}:${stats.size}:${stats.mode}`
        } catch (error) {
          throwIfAiVaultScanCancelled(signal)
          if (error instanceof Error && error.name === 'AbortError') {
            throw error
          }
          if (error instanceof WslTranscriptFsError) {
            throw error
          }
          return 'missing'
        }
      })
    )
    return parts.join('|')
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return null
  }
}

export function collectBackfillItems(args: {
  retentionCutoff: number | null
  candidates: readonly SessionFileChoice[]
  rows: ReadonlyMap<string, SessionSearchFileRow>
  readPaths: ReadonlySet<string>
  retiredPaths: ReadonlySet<string>
  includeRow: (row: SessionSearchFileRow) => boolean
}): Map<string, BackfillItem[]> {
  const cutoffMs = args.retentionCutoff
  const byHistoryPath = new Map<string, BackfillItem[]>()
  for (const choice of args.candidates) {
    for (const candidate of physicalSessionCandidates(choice)) {
      if (candidate.agent !== 'antigravity' || !candidate.antigravityHistoryPath) {
        continue
      }
      const path = candidate.file.path
      if (args.readPaths.has(path) || args.retiredPaths.has(path)) {
        continue
      }
      if (cutoffMs !== null && candidate.file.mtimeMs < cutoffMs) {
        continue
      }
      const row = args.rows.get(path)
      if (!row || row.state !== 'current' || !args.includeRow(row)) {
        continue
      }
      const sessionId = antigravityConversationIdFromTranscriptPath(path)
      if (!sessionId) {
        continue
      }
      const list = byHistoryPath.get(candidate.antigravityHistoryPath) ?? []
      list.push({ path, sessionId, rank: row.sessionRowId ?? candidate.file.mtimeMs })
      byHistoryPath.set(candidate.antigravityHistoryPath, list)
    }
  }
  return byHistoryPath
}

function evictOldest<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest === undefined) {
      break
    }
    map.delete(oldest)
  }
}
