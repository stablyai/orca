import {
  antigravityProfileAppDataDir,
  requireAntigravityProfile
} from '../../../antigravity/profiles/antigravity-profile-paths'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultScanOptions,
  SessionFileChoice,
  SessionFileDiscovery
} from '../../session-scanner-types'
import { ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES } from './antigravity-history-prompt'
import {
  createAntigravityWorkspaceResolver,
  EMPTY_ALREADY_RESOLVED,
  readLocalAntigravityHistory,
  type AntigravityWorkspaceIndexCache,
  type AntigravityWorkspaceResolver
} from './session-scanner-antigravity-history'
import {
  antigravityConversationIdFromTranscriptPath,
  antigravityHistoryPathForBrainDir,
  antigravityHistoryPathFromTranscriptPath,
  isAntigravitySessionSlotHistoryPath
} from './session-scanner-antigravity-paths'
import { readAntigravityOpeningPrompt } from './session-scanner-antigravity-parser'
import { antigravitySummariesDbPath } from './session-scanner-antigravity-metadata'
import {
  createAntigravitySummaryWorkspaceLookup,
  createAntigravitySummaryWorkspaceSession
} from './session-scanner-antigravity-summaries-db'

type ActiveAntigravityScan = {
  resolver: AntigravityWorkspaceResolver
  title: (sessionId: string, historyPath: string) => Promise<string | null>
}

const activeWorkspaceResolver = new AsyncLocalStorage<ActiveAntigravityScan>()

export function activeAntigravityWorkspaceResolver(): AntigravityWorkspaceResolver | undefined {
  return activeWorkspaceResolver.getStore()?.resolver
}

/** A `/resume` rename rewrites only the summaries DB, so each scanned row re-reads its name. */
export function activeAntigravityScanTitle(): ActiveAntigravityScan['title'] | undefined {
  return activeWorkspaceResolver.getStore()?.title
}

/** Group interleaved Antigravity candidates contiguously by root in their original slots. */
export function cohortAntigravityCandidatesByRoot<T extends SessionFileChoice>(
  candidates: readonly T[]
): T[] {
  const buckets = new Map<string, T[]>()
  let firstRoot: string | undefined
  let lastRoot: string | undefined
  let interleaved = false
  for (const choice of candidates) {
    if (choice.agent !== 'antigravity' || !choice.antigravityHistoryPath) {
      continue
    }
    const root = choice.antigravityHistoryPath
    firstRoot ??= root
    let bucket = buckets.get(root)
    if (!bucket) {
      bucket = []
      buckets.set(root, bucket)
    } else if (lastRoot !== root) {
      interleaved = true
    }
    bucket.push(choice)
    lastRoot = root
  }
  if (!interleaved || buckets.size <= 1) {
    return [...candidates]
  }
  const ordered: T[] = []
  for (const bucket of buckets.values()) {
    for (const item of bucket) {
      ordered.push(item)
    }
  }
  let agIndex = 0
  return candidates.map((choice) =>
    choice.agent === 'antigravity' && choice.antigravityHistoryPath ? ordered[agIndex++]! : choice
  )
}

export function collectAntigravityCandidateIds(
  discoveries: readonly SessionFileDiscovery[]
): Map<string, Set<string>> {
  const byHistoryPath = new Map<string, Set<string>>()
  for (const discovery of discoveries) {
    if (discovery.agent !== 'antigravity' || discovery.orcaJournal) {
      continue
    }
    const fallbackHistoryPath = antigravityHistoryPathForBrainDir(discovery.rootDir)
    for (const list of [discovery.files, discovery.scopeFiles ?? []]) {
      for (const file of list) {
        const conversationId = antigravityConversationIdFromTranscriptPath(file.path)
        if (!conversationId) {
          continue
        }
        const historyPath =
          antigravityHistoryPathFromTranscriptPath(file.path) ?? fallbackHistoryPath
        let ids = byHistoryPath.get(historyPath)
        if (!ids) {
          ids = new Set()
          byHistoryPath.set(historyPath, ids)
        }
        ids.add(conversationId)
      }
    }
  }
  return byHistoryPath
}

function collectAntigravitySlotJournalCwds(
  discoveries: readonly SessionFileDiscovery[]
): Map<string, Map<string, string>> | null {
  let byHistoryPath: Map<string, Map<string, string>> | null = null
  for (const discovery of discoveries) {
    if (!discovery.antigravitySlotJournalCwds?.size) {
      continue
    }
    byHistoryPath ??= new Map()
    for (const [historyPath, convCwds] of discovery.antigravitySlotJournalCwds) {
      let merged = byHistoryPath.get(historyPath)
      if (!merged) {
        merged = new Map()
        byHistoryPath.set(historyPath, merged)
      }
      for (const [convId, cwd] of convCwds) {
        merged.set(convId, cwd)
      }
    }
  }
  return byHistoryPath
}

export type AntigravityWorkspaceScanContext = {
  resolver: AntigravityWorkspaceResolver
  /** Create a fresh resolver sharing this scan's DB handle and index cache without stale per-pass misses. */
  createFreshResolver: (
    candidateIds?:
      | ReadonlyMap<string, ReadonlySet<string>>
      | ((historyPath?: string) => ReadonlyMap<string, ReadonlySet<string>>)
  ) => AntigravityWorkspaceResolver
  sawPreparingReader: () => boolean
  sawMetadataFailure: (historyPath: string) => boolean
  sawSummaryFailure: (dbPath: string) => boolean
  sawTransientFailure: (historyPath: string, dbPath: string) => boolean
}

/** Share one scan-scoped Antigravity workspace resolver across transcript reads and consumers. */
export async function withAntigravityWorkspaceScan<T>(
  args: {
    profiles?: AiVaultScanOptions['antigravityProfiles']
    discoveries: readonly SessionFileDiscovery[]
    candidateIds?: (historyPath?: string) => ReadonlyMap<string, ReadonlySet<string>>
    titleCandidateIds?: (historyPath?: string) => ReadonlyMap<string, ReadonlySet<string>>
    signal?: AbortSignal
    onIssue?: (issue: AiVaultScanIssue) => void
    fingerprintMetadata?: (historyPath: string) => Promise<string | null>
    indexCache?: AntigravityWorkspaceIndexCache
    maxRetainedIndexBytes?: number
  },
  fn: (scan: AntigravityWorkspaceScanContext) => Promise<T>
): Promise<T> {
  const summarySession = createAntigravitySummaryWorkspaceSession({
    signal: args.signal,
    onIssue: args.onIssue
  })
  const shared = join(homedir(), '.gemini', 'antigravity-cli', 'history.jsonl')
  const profiles = args.profiles
  const savedPaths = new Map<string, Promise<string | null>>()
  const profilePath = (data: string, id: string) => {
    let path = savedPaths.get(id)
    if (!path) {
      path = requireAntigravityProfile(data, id, homedir())
        .then((dir) => join(antigravityProfileAppDataDir(dir), 'history.jsonl'))
        .catch(() => null)
      savedPaths.set(id, path)
    }
    return path
  }
  const failedMetadataRoots = new Set<string>()
  const slotJournalCwds = collectAntigravitySlotJournalCwds(args.discoveries)
  let lazyCandidateIds: Map<string, Set<string>> | null = null
  const getCandidateIds =
    args.candidateIds ??
    ((): ReadonlyMap<string, ReadonlySet<string>> =>
      (lazyCandidateIds ??= collectAntigravityCandidateIds(args.discoveries)))
  const getTitleCandidateIds = args.titleCandidateIds ?? getCandidateIds
  // Scan-scoped: a rename can land between passes, so each pass reuses one read per database.
  const lookupSummaryTitle = createAntigravitySummaryWorkspaceLookup(
    summarySession.readTitles,
    getTitleCandidateIds
  )
  try {
    const buildResolver = (
      overrideIds?:
        | ReadonlyMap<string, ReadonlySet<string>>
        | ((historyPath?: string) => ReadonlyMap<string, ReadonlySet<string>>),
      includeOpeningPromptReader = false
    ): AntigravityWorkspaceResolver => {
      const lookup = createAntigravitySummaryWorkspaceLookup(
        summarySession.readWorkspaces,
        overrideIds ?? getCandidateIds
      )
      const saved = new Set<string>()
      const primary = createAntigravityWorkspaceResolver(
        (path, onTransientError) =>
          readLocalAntigravityHistory(path, args.signal, onTransientError),
        (db, id, resolved, path) => lookup(db, id, resolved, saved.has(path) ? shared : path),
        {
          ...(args.indexCache && args.fingerprintMetadata
            ? { indexCache: args.indexCache, fingerprintMetadata: args.fingerprintMetadata }
            : {}),
          maxRetainedIndexBytes:
            args.maxRetainedIndexBytes ??
            (args.indexCache ? ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES : undefined),
          onMetadataReadFailure: (historyPath) => failedMetadataRoots.add(historyPath),
          ...(includeOpeningPromptReader
            ? {
                readOpeningPrompt: (filePath: string, onError?: () => void) =>
                  readAntigravityOpeningPrompt(filePath, args.signal, onError)
              }
            : {}),
          ...(slotJournalCwds
            ? {
                slotJournalCwd: (historyPath: string, sessionId: string) =>
                  slotJournalCwds.get(historyPath)?.get(sessionId) ?? null
              }
            : {})
        }
      )
      if (!profiles) {
        return primary
      }
      return {
        ...primary,
        async enrich(session, path, options) {
          const result = await primary.enrich(session, path, options)
          if (result.cwd || path !== shared) {
            return result
          }
          for (const id of profiles.accountIds) {
            args.signal?.throwIfAborted()
            const profile = await profilePath(profiles.dataDirectory, id)
            if (!profile) {
              continue
            }
            saved.add(profile)
            const row = await primary.enrich(session, profile, options)
            if (row.cwd) {
              return row
            }
          }
          return result
        }
      }
    }
    const resolver = buildResolver()
    // `agy /resume` F2 renames update only `conversation_summaries.db`, so it outranks the stale JSON cache.
    const title = async (sessionId: string, historyPath: string): Promise<string | null> => {
      try {
        const fromSummary = await lookupSummaryTitle(
          antigravitySummariesDbPath(historyPath),
          sessionId,
          EMPTY_ALREADY_RESOLVED,
          historyPath
        )
        if (fromSummary || isAntigravitySessionSlotHistoryPath(historyPath)) {
          return fromSummary
        }
        return (await resolver.metadataTitle?.(historyPath, sessionId)) ?? null
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }
        return null
      }
    }
    return await activeWorkspaceResolver.run({ resolver, title }, () =>
      fn({
        resolver,
        createFreshResolver: (overrideIds) => buildResolver(overrideIds, true),
        sawPreparingReader: summarySession.sawPreparingReader,
        sawMetadataFailure: (historyPath) => failedMetadataRoots.has(historyPath),
        sawSummaryFailure: (dbPath) => summarySession.sawTransientFailure(dbPath),
        sawTransientFailure: (historyPath, dbPath) =>
          failedMetadataRoots.has(historyPath) || summarySession.sawTransientFailure(dbPath)
      })
    )
  } finally {
    summarySession.dispose()
  }
}
