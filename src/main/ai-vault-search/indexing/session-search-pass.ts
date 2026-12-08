import { physicalSessionCandidates } from '../../ai-vault/session-scanner-types'
import type { AiVaultScanIssue } from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  cursorChatMetaRefusals,
  withCursorChatMetaScan
} from '../../ai-vault/scanners/cursor/session-scanner-cursor-chat-meta'
import { recordSessionScanIssue } from '../../ai-vault/parsing/session-scan-issues'
import { withSessionParseCacheTrace } from '../../ai-vault/parse-cache/session-parse-cache-trace'
import {
  mergeDegradedRoots,
  scanIssueDegradedRoots,
  unreadableRoots,
  type SessionSearchDegradedRoot
} from '../discovery/session-search-degraded-roots'
import { retireDeletedSessionSearchSources } from '../discovery/session-search-deleted-sources'
import type { SessionSearchDirectoryReader } from '../discovery/session-search-directory-listings'
import {
  cohortAntigravityCandidatesByRoot,
  withAntigravityWorkspaceScan
} from '../../ai-vault/scanners/antigravity/antigravity-workspace-scan'
import { ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES } from '../../ai-vault/scanners/antigravity/antigravity-history-prompt'
import {
  antigravityMetadataFingerprint,
  backfillAntigravitySessionCwds,
  type AntigravityWorkspaceSearchCache
} from './session-search-antigravity-cwd-backfill'
import {
  collectAdmittedAntigravityWindow,
  createAdmittedAntigravityPrefetchState
} from './session-search-antigravity-prefetch'
import { runSessionSearchIndexPass } from './session-search-index-pass'
import {
  discoverSessionSearchCandidates,
  isUnderScanRoot,
  sessionSearchEmptiedRoots,
  sessionSearchRootListings,
  type SessionSearchScanRoots
} from '../discovery/session-search-scan-roots'
import type {
  SessionSearchFileRow,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'
import { sessionSearchEnumeratedContainers } from '../discovery/session-search-synthetic-sources'
import type { SessionDiscoveryStatCache } from '../../ai-vault/discovery/session-discovery-stat-cache'

// Bound recent-cycle retirement work and prioritize rows within the recency window.
const RETIREMENT_ROWS_PER_CYCLE = 512

// Count directory reads so many rows under one unreadable directory cannot exhaust the budget.
const RETIREMENT_DIRECTORIES_PER_PASS = 512

export type SessionSearchPassArgs = {
  store: SessionSearchIndexStore
  roots: SessionSearchScanRoots
  /** A sweep lists every root; a cycle lists the newest N per agent. */
  full: boolean
  recentPerAgent: number
  /** Roots with transcripts on the previous pass; undefined before any observation. */
  previousRootsWithFiles?: ReadonlySet<string>
  /** Armed after discovery; the returned check stops transcript reads, while retirement still finishes. */
  readDeadline?: () => () => boolean
  /** A sweep repeated to finish deferred reads skips the retention purge its first pass ran. */
  skipPurge?: boolean
  /** Lets discovery reuse stats of quiet indexed files. */
  statCache?: SessionDiscoveryStatCache
  /** Cache directory reads across discovery-health and retirement checks for this pass. */
  listings: SessionSearchDirectoryReader
  /** Cache parsed Antigravity workspace indexes and backfill cursors across passes. */
  antigravityWorkspaceCache?: AntigravityWorkspaceSearchCache
  signal?: AbortSignal
}

export type SessionSearchPassResult = {
  /** Roots with discovered transcripts, retained to detect newly emptied roots. */
  rootsWithFiles: Set<string>
  degradedRoots: SessionSearchDegradedRoot[]
  orcaJournal: { path: string; enumerated: boolean; limitedOmissionRoot?: string } | null
  /** Ignore health findings from an incomplete pass. */
  completed: boolean
  /** Deferred reads require another sweep to reach backlog outside the recent window. */
  outOfTime: boolean
  /** Deferred candidates excluding due rows, which status already counts from the database. */
  left: number
}

export async function runSessionSearchPass(
  args: SessionSearchPassArgs
): Promise<SessionSearchPassResult> {
  const { store, signal } = args
  await store.prepare?.()
  if (args.full && !args.skipPurge) {
    // Apply narrowed retention before the new instance’s first discovery.
    await store.purgeOlderThan(store.retentionCutoff, signal)
  }
  return withCursorChatMetaScan(args.roots, async () => {
    const swept = await discoverSessionSearchCandidates(args.roots, {
      limitPerAgent: args.full ? Number.POSITIVE_INFINITY : args.recentPerAgent,
      statCache: args.statCache,
      signal
    })
    const issues: AiVaultScanIssue[] = [...swept.issues]

    let completed = true
    let outOfTime = false
    let left = 0
    const candidates = cohortAntigravityCandidatesByRoot(swept.candidates)
    const rows = new Map(store.files().map((row) => [row.path, row]))
    const overdue = args.readDeadline?.()
    let activeCandidateIndex = 0
    const prefetchState = createAdmittedAntigravityPrefetchState()
    const nextAdmittedPrefetchWindow = (
      targetHistoryPath?: string
    ): ReadonlyMap<string, ReadonlySet<string>> =>
      collectAdmittedAntigravityWindow(
        candidates,
        rows,
        store,
        prefetchState,
        activeCandidateIndex,
        overdue,
        targetHistoryPath
      )
    try {
      await withAntigravityWorkspaceScan(
        {
          discoveries: swept.discoveries,
          // Bound summary prefetch to admitted transcripts ahead of the active read and honor overdue().
          candidateIds: nextAdmittedPrefetchWindow,
          signal,
          onIssue: (issue) => recordSessionScanIssue(issues, issue),
          fingerprintMetadata: args.antigravityWorkspaceCache
            ? (historyPath) => antigravityMetadataFingerprint(historyPath, signal)
            : undefined,
          indexCache: args.antigravityWorkspaceCache?.indexCache,
          maxRetainedIndexBytes: ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES
        },
        async ({ createFreshResolver, sawTransientFailure, sawSummaryFailure }) => {
          const read = await withSessionParseCacheTrace('index', () =>
            runSessionSearchIndexPass(store, candidates, {
              signal,
              rows,
              overdue,
              onCandidateIndex: (index) => {
                activeCandidateIndex = index
              }
            })
          )
          outOfTime = read.outOfTime
          left = read.left
          // Rows retired as outranked copies are not deleted sources.
          const retiredPaths = new Set(read.retired)
          for (const path of read.retired) {
            rows.delete(path)
          }
          if (!outOfTime) {
            const backfill = await backfillAntigravitySessionCwds({
              store,
              candidates,
              rows,
              readPaths: read.readPaths,
              retiredPaths,
              createResolver: createFreshResolver,
              sawTransientFailure,
              sawSummaryFailure,
              full: args.full,
              cache: args.antigravityWorkspaceCache,
              overdue,
              signal
            })
            outOfTime ||= backfill.outOfTime
          }
        }
      )
    } catch (error) {
      if (!signal?.aborted) {
        throw error
      }
      completed = false
    }

    const listings = sessionSearchRootListings(args.roots, swept.discoveries)
    const roots = listings.map((listing) => listing.root)
    const rootsWithFiles = new Set(
      listings.filter((listing) => listing.files > 0).map((listing) => listing.root)
    )
    const previousRootsWithFiles = args.previousRootsWithFiles
    const physical = swept.candidates.flatMap(physicalSessionCandidates)
    const discovered = new Set(physical.map((candidate) => candidate.file.path))
    const journalPath = args.roots.orcaJournalDbPath
    const journal = journalPath
      ? swept.discoveries.find(
          (discovery) => discovery.orcaJournal && discovery.sqliteContainer?.path === journalPath
        )
      : undefined
    const observedJournal =
      journalPath &&
      journal &&
      !issues.some(
        (issue) =>
          issue.kind !== 'notice' && (issue.path === journalPath || issue.path === journal.rootDir)
      )
        ? { path: journalPath, root: journal.rootDir }
        : null
    // Only unlimited discovery can prove a synthetic session is absent from its container.
    const enumeratedContainers =
      completed && args.full
        ? sessionSearchEnumeratedContainers(physical, issues, swept.discoveries)
        : undefined
    // An incomplete read pass cannot prove deletions or clear degraded-root findings.
    const retirement = completed
      ? await retireDeletedSessionSearchSources({
          store,
          paths: retirementCandidates(rows, discovered, roots, args.full),
          roots,
          discovered,
          enumeratedContainers,
          limitedOrcaJournal: args.full ? undefined : observedJournal?.path,
          emptiedRoots: previousRootsWithFiles
            ? sessionSearchEmptiedRoots(previousRootsWithFiles, rootsWithFiles)
            : new Set(),
          listings: args.listings,
          retiredFileRoots: swept.discoveries.flatMap((discovery) =>
            discovery.agent === 'hermes' ? [discovery.rootDir] : (discovery.aliasRootDirs ?? [])
          ),
          directoryLimit: RETIREMENT_DIRECTORIES_PER_PASS,
          signal
        })
      : null

    for (const refusal of cursorChatMetaRefusals()) {
      recordSessionScanIssue(issues, {
        agent: 'cursor',
        path: refusal.chatsRoot,
        ...refusal.text
      })
    }
    // Discovery suppresses readdir failures; check empty roots explicitly to expose those failures.
    const unlistable = completed
      ? await unreadableRoots(
          roots.filter((root) => !rootsWithFiles.has(root)),
          args.listings,
          signal
        )
      : []

    await store.flush?.()
    const degradedRoots = mergeDegradedRoots(
      scanIssueDegradedRoots(roots, issues, swept.discoveries),
      retirement?.degradedRoots ?? [],
      unlistable
    )
    const limitedOmission = retirement?.limitedOrcaJournalOmission
    return {
      rootsWithFiles,
      degradedRoots: limitedOmission
        ? mergeDegradedRoots(degradedRoots, [limitedOmission])
        : degradedRoots,
      orcaJournal:
        observedJournal && !degradedRoots.some(({ root }) => root === observedJournal.root)
          ? {
              path: observedJournal.path,
              enumerated: enumeratedContainers?.has(observedJournal.path) === true,
              ...(limitedOmission?.root === observedJournal.root
                ? { limitedOmissionRoot: limitedOmission.root }
                : {})
            }
          : null,
      completed,
      outOfTime,
      left
    }
  })
}

/** Retire undiscovered rows; recent cycles check only the newest rows under discovered roots. */
function retirementCandidates(
  rows: ReadonlyMap<string, SessionSearchFileRow>,
  discovered: ReadonlySet<string>,
  roots: readonly string[],
  full: boolean
): string[] {
  const undiscovered = [...rows.values()].filter((row) => !discovered.has(row.path))
  if (full) {
    return undiscovered.map((row) => row.path)
  }
  return undiscovered
    .filter((row) => roots.some((root) => isUnderScanRoot(row.path, root)))
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, RETIREMENT_ROWS_PER_CYCLE)
    .map((row) => row.path)
}
