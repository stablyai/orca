import { AsyncLocalStorage } from 'node:async_hooks'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { SessionFileChoice, SessionFileDiscovery } from '../../session-scanner-types'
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
  antigravityHistoryPathForBrainDir
} from './session-scanner-antigravity-paths'
import { readAntigravityOpeningPrompt } from './session-scanner-antigravity-parser'
import {
  antigravityCachePath,
  antigravitySummariesDbPath
} from './session-scanner-antigravity-metadata'
import { readAntigravityMetadataTitles } from './session-scanner-antigravity-title-index'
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
    const historyPath = antigravityHistoryPathForBrainDir(discovery.rootDir)
    let ids = byHistoryPath.get(historyPath)
    for (const list of [discovery.files, discovery.scopeFiles ?? []]) {
      for (const file of list) {
        const conversationId = antigravityConversationIdFromTranscriptPath(file.path)
        if (!conversationId) {
          continue
        }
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
    discoveries: readonly SessionFileDiscovery[]
    candidateIds?: (historyPath?: string) => ReadonlyMap<string, ReadonlySet<string>>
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
  const failedMetadataRoots = new Set<string>()
  let lazyCandidateIds: Map<string, Set<string>> | null = null
  const getCandidateIds =
    args.candidateIds ??
    ((): ReadonlyMap<string, ReadonlySet<string>> =>
      (lazyCandidateIds ??= collectAntigravityCandidateIds(args.discoveries)))
  // Scan-scoped: a rename can land between passes, so each pass reuses one read per database.
  const lookupSummaryTitle = createAntigravitySummaryWorkspaceLookup(
    summarySession.readTitles,
    getCandidateIds
  )
  // The title reader ranks `conversation_metadata.json` above the summaries DB, so the scan does too.
  const metadataTitles = new Map<string, Promise<Map<string, string>>>()
  const metadataTitle = (sessionId: string, historyPath: string): Promise<string | null> => {
    const metadataPath = antigravityCachePath(historyPath, 'conversation_metadata.json')
    let titles = metadataTitles.get(metadataPath)
    if (!titles) {
      titles = readAntigravityMetadataTitles(metadataPath, args.signal)
      metadataTitles.set(metadataPath, titles)
    }
    return titles.then((byId) => byId.get(sessionId) ?? null)
  }
  const title = async (sessionId: string, historyPath: string): Promise<string | null> => {
    try {
      const fromMetadata = await metadataTitle(sessionId, historyPath)
      if (fromMetadata) {
        return fromMetadata
      }
      return await lookupSummaryTitle(
        antigravitySummariesDbPath(historyPath),
        sessionId,
        EMPTY_ALREADY_RESOLVED,
        historyPath
      )
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      return null
    }
  }
  try {
    const buildResolver = (
      overrideIds?:
        | ReadonlyMap<string, ReadonlySet<string>>
        | ((historyPath?: string) => ReadonlyMap<string, ReadonlySet<string>>),
      includeOpeningPromptReader = false
    ): AntigravityWorkspaceResolver =>
      createAntigravityWorkspaceResolver(
        (path, onTransientError) =>
          readLocalAntigravityHistory(path, args.signal, onTransientError),
        createAntigravitySummaryWorkspaceLookup(
          summarySession.readWorkspaces,
          overrideIds ?? getCandidateIds
        ),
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
            : {})
        }
      )
    const resolver = buildResolver()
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
