import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { throwIfAiVaultScanCancelled } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import {
  createSessionParseStats,
  parseAgentSessionFileCached,
  type SessionParseStats
} from '../../ai-vault/parse-cache/session-scanner-parse-cache'
import { isTranscriptSourceFailure } from '../../ai-vault/parsing/session-scanner-jsonl-reader'
import {
  physicalSessionCandidates,
  type SessionFileCandidate,
  type SessionFileChoice
} from '../../ai-vault/session-scanner-types'
import { fileIdentity } from '../storage/session-search-file-cursor'
import { REMOVALS_PER_FLUSH } from '../discovery/session-search-deleted-sources'
import {
  isCurrentSessionSearchAlias,
  sessionSearchReadDecision
} from './session-search-read-decision'
import type {
  SessionSearchFileRow,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'

export type SessionSearchIndexPassOptions = {
  signal?: AbortSignal
  /** Snapshot of indexed rows; a missing key means the path has no row. */
  rows: ReadonlyMap<string, SessionSearchFileRow>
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
  let heldRemovals = 0
  let retirementOverdue = false
  const retired: string[] = []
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
      const cursor = row ? store.indexedFile(path, fileIdentity(candidate.file)) : null
      const decision = sessionSearchReadDecision({ candidate, row, cursor, cutoffMs })
      if (decision === 'skip') {
        if (isCurrentSessionSearchAlias({ candidate, row, cursor, cutoffMs })) {
          deferred = false
          // Later sweeps finish a large first cleanup; the preferred copy stays current.
          const copies = choice.outrankedCopies
          if (position + 1 < aliases.length || copies) {
            const outranked = aliases.slice(position + 1)
            for (const copyPath of retirableAliasRows(options.rows, candidate, outranked, copies)) {
              if (outOfTime || retirementOverdue) {
                break
              }
              store.removeFile(copyPath)
              retired.push(copyPath)
              if (++heldRemovals >= REMOVALS_PER_FLUSH) {
                heldRemovals = 0
                await store.flush?.()
                throwIfAiVaultScanCancelled(options.signal)
                retirementOverdue = options.overdue?.() === true
              }
            }
          }
          break
        }
        continue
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
        console.warn(
          '[ai-vault-search] indexing skipped',
          candidate.agent,
          error instanceof Error ? error.name : 'ParseError'
        )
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
        console.warn(
          '[ai-vault-search] indexing skipped',
          candidate.agent,
          error instanceof Error ? error.name : 'FlushError'
        )
      }
      break
    }
    if (deferred && !due) {
      left += 1
    }
  }
  return { stats, outOfTime, left, retired, readPaths }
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
        (copy.agent === 'antigravity' ||
          (copy.file.mtimeMs === preferred.file.mtimeMs &&
            (copy.file.path.endsWith('.zst') !== preferred.file.path.endsWith('.zst') ||
              copy.file.sizeBytes === preferred.file.sizeBytes)))
      ) {
        yield copy.file.path
      }
    }
  }
}
