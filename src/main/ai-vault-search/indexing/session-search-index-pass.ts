import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { throwIfAiVaultScanCancelled } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import {
  createSessionParseStats,
  parseAgentSessionFileCached,
  type SessionParseStats
} from '../../ai-vault/parse-cache/session-scanner-parse-cache'
import { isTranscriptSourceFailure } from '../../ai-vault/parsing/session-scanner-jsonl-reader'
import { canonicalCodexRolloutKey } from '../../ai-vault/scanners/codex/codex-session-root-dedup'
import { resolveRolloutStem, rolloutNames } from '../../codex/history/cleanup/codex-rollout-names'
import { isArchivedCodexRolloutPath } from '../../codex/history/resume/codex-rollout-layout'
import {
  physicalSessionCandidates,
  type SessionFileCandidate,
  type SessionFileChoice
} from '../../ai-vault/session-scanner-types'
import { fileIdentity } from '../storage/session-search-file-cursor'
import { isUnderScanRoot } from '../discovery/session-search-scan-roots'
import { REMOVALS_PER_FLUSH } from '../discovery/session-search-deleted-sources'
import type { SessionSearchDirectoryReader } from '../discovery/session-search-directory-listings'
import {
  isCurrentSessionSearchAlias,
  resolveSessionSearchIndexedFile,
  sessionSearchReadDecision
} from './session-search-read-decision'
import type {
  SessionSearchFileRow,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'

type SessionSearchIndexPassOptions = {
  signal?: AbortSignal
  /** Snapshot of indexed rows; a missing key means the path has no row. */
  rows: ReadonlyMap<string, SessionSearchFileRow>
  /** Set by recent passes, which list each folder's newest files in these Codex homes apart. */
  recentPassCodexHomes?: readonly string[]
  listings: Pick<SessionSearchDirectoryReader, 'entryExists'>
  /** Stop between files once overdue, but always read one file to avoid starving large transcripts. */
  overdue?: () => boolean
  /** Reports the current outer candidate index so lazy summary prefetch starts at the active read. */
  onCandidateIndex?: (index: number) => void
}

/** Deferred candidates stay owed by their stored state; left counts backlog outside the due-row count. */
export async function runSessionSearchIndexPass(
  store: SessionSearchIndexStore,
  candidates: readonly SessionFileChoice[],
  options: SessionSearchIndexPassOptions
): Promise<{
  stats: SessionParseStats
  outOfTime: boolean
  left: number
  retired: string[]
  readPaths: Set<string>
}> {
  const stats = createSessionParseStats()
  const cutoffMs = store.retentionCutoff
  const acceptsReads = () => store.acceptingReads !== false
  let read = 0
  let outOfTime = false
  let left = 0
  const retirement: AliasRetirement = { retired: [], held: 0, overdue: false }
  const readPaths = new Set<string>()
  for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
    // Yield periodically so direct SQLite cursor lookups never starve interactive IPC on large histories.
    if (candidateIndex > 0 && candidateIndex % 64 === 0) {
      await yieldToEventLoop()
    }
    const choice = candidates[candidateIndex]!
    options.onCandidateIndex?.(candidateIndex)
    throwIfAiVaultScanCancelled(options.signal)
    if (!acceptsReads()) {
      break
    }
    if (
      options.recentPassCodexHomes &&
      (await isIndexedCodexRolloutCopy(choice, options.recentPassCodexHomes, options))
    ) {
      continue
    }
    let deferred = false
    let due = false
    let admitted = false
    const aliases = physicalSessionCandidates(choice)
    for (const [position, candidate] of aliases.entries()) {
      throwIfAiVaultScanCancelled(options.signal)
      if (!acceptsReads()) {
        break
      }
      const path = candidate.file.path
      const row = options.rows.get(path)
      const cursor = resolveSessionSearchIndexedFile(store, row, path, fileIdentity(candidate.file))
      const decision = sessionSearchReadDecision({ candidate, row, cursor, cutoffMs })
      if (decision === 'skip') {
        if (!isCurrentSessionSearchAlias({ candidate, row, cursor, cutoffMs })) {
          continue
        }
        deferred = false
        // Later sweeps finish a large first cleanup; the preferred copy stays current.
        const copies = choice.outrankedCopies
        if (position + 1 < aliases.length || copies) {
          const outranked = aliases.slice(position + 1)
          const copyPaths = retirableAliasRows(options.rows, candidate, outranked, copies)
          while (
            !outOfTime &&
            !retirement.overdue &&
            removeRowsUntilFlushDue(store, copyPaths, retirement)
          ) {
            await store.flush?.()
            throwIfAiVaultScanCancelled(options.signal)
            retirement.overdue = options.overdue?.() === true
          }
        }
        break
      }
      if (!admitted) {
        outOfTime ||= read > 0 && options.overdue?.() === true
      }
      if (outOfTime && !admitted) {
        deferred = true
        due ||= row?.state === 'due'
        continue
      }
      throwIfAiVaultScanCancelled(options.signal)
      if (!acceptsReads()) {
        break
      }
      admitted = true
      read += 1
      try {
        await parseAgentSessionFileCached(
          candidate,
          process.platform,
          stats,
          decision,
          options.signal,
          true
        )
        readPaths.add(path)
      } catch (error) {
        throwIfAiVaultScanCancelled(options.signal)
        warnIndexingSkipped(candidate, error, 'ParseError')
        if (isTranscriptSourceFailure(error)) {
          continue
        }
        break
      }
      // Consumer/store failures cannot authorize reading another physical alias.
      try {
        await store.flush?.()
      } catch (error) {
        throwIfAiVaultScanCancelled(options.signal)
        warnIndexingSkipped(candidate, error, 'FlushError')
      }
      break
    }
    if (deferred && !due) {
      left += 1
    }
  }
  return { stats, outOfTime, left, retired: retirement.retired, readPaths }
}

function warnIndexingSkipped(
  candidate: SessionFileCandidate,
  error: unknown,
  fallbackName: string
): void {
  console.warn(
    '[ai-vault-search] indexing skipped',
    candidate.agent,
    error instanceof Error ? error.name : fallbackName
  )
}

type AliasRetirement = {
  retired: string[]
  /** Rows removed since the last flush, counted across candidates. */
  held: number
  overdue: boolean
}

/** Returns true when the removed rows must be flushed first, false when no copy is left. */
function removeRowsUntilFlushDue(
  store: SessionSearchIndexStore,
  copyPaths: Iterator<string>,
  retirement: AliasRetirement
): boolean {
  for (let copy = copyPaths.next(); !copy.done; copy = copyPaths.next()) {
    store.removeFile(copy.value)
    retirement.retired.push(copy.value)
    if (++retirement.held >= REMOVALS_PER_FLUSH) {
      retirement.held = 0
      return true
    }
  }
  return false
}

/** Hardlinks, moves and Codex archives keep mtime; same-format copies must also match size. */
function* retirableAliasRows(
  rows: ReadonlyMap<string, SessionSearchFileRow>,
  preferred: SessionFileCandidate,
  ...outranked: (readonly SessionFileCandidate[] | undefined)[]
): Generator<string> {
  for (const copies of outranked) {
    for (const copy of copies ?? []) {
      if (
        copy.file.path !== preferred.file.path &&
        rows.has(copy.file.path) &&
        // Antigravity aliases are one logs dir's compact and full transcripts, which never share a stamp.
        (copy.agent === 'antigravity' || isRedundantCopy(copy.file, preferred.file))
      ) {
        yield copy.file.path
      }
    }
  }
}

type CopyStamp = { path: string; mtimeMs: number; sizeBytes?: number | null }

/** An archived copy can be older than the chat's live copy, continued in another Codex home. */
function isRedundantCopy(copy: CopyStamp, kept: CopyStamp): boolean {
  return (
    (isArchivedCodexRolloutPath(copy.path) && !isArchivedCodexRolloutPath(kept.path)) ||
    (copy.mtimeMs === kept.mtimeMs &&
      (copy.path.endsWith('.zst') !== kept.path.endsWith('.zst') ||
        copy.sizeBytes === kept.sizeBytes))
  )
}

/**
 * A recent pass lists each Codex folder's newest files apart, so a copy can arrive without the alias
 * the index keeps; reading it would add a row the next sweep retires again (#66578).
 */
async function isIndexedCodexRolloutCopy(
  choice: SessionFileChoice,
  homes: readonly string[],
  { rows, listings, signal }: SessionSearchIndexPassOptions
): Promise<boolean> {
  const path = choice.file.path
  if (choice.agent !== 'codex' || choice.alternatives || rows.has(path)) {
    return false
  }
  const key = canonicalCodexRolloutKey(path)
  const stem = key && resolveRolloutStem(homes, path)
  if (!stem) {
    return false
  }
  const copies = rolloutNames(homes, stem).filter((copy) => {
    const row = rows.get(copy.path)
    return (
      row?.state === 'current' &&
      canonicalCodexRolloutKey(row.path) === key &&
      isRedundantCopy(choice.file, row)
    )
  })
  for (const copy of copies) {
    // Codex archives and compresses by moving the file, so its own home's row may name the old path.
    if (
      !isUnderScanRoot(path, copy.home) ||
      (await listings.entryExists(copy.path, signal)).found !== false
    ) {
      return true
    }
  }
  return false
}
