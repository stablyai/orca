import {
  ANTIGRAVITY_INDEX_MAX_BYTES,
  antigravityCachePath,
  antigravityHomePathsForScanRoot,
  antigravityMetadataWorkspaces,
  antigravitySummariesDbPath,
  readBoundedAntigravityIndex
} from './session-scanner-antigravity-metadata'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  openTranscriptReadStream,
  wslGatedStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  NodeFileNotRegularError,
  NodeFileReadTooLargeError,
  readNodeFileWithinLimit
} from '../../../../shared/file-content/node-bounded-file-reader'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { parseJsonObject } from '../../parsing/session-json-object'
import {
  estimateAntigravityWorkspaceIndexBytes,
  findAntigravityIndexedWorkspace,
  indexAntigravityHistory,
  type AntigravityHistoryIndex
} from './antigravity-history-prompt'
import { antigravitySessionOrigin } from '../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  antigravityAcpSessionMetadataPath,
  isAntigravitySessionSlotTranscriptPath
} from './session-scanner-antigravity-paths'

function isDeterministicMetadataReadMiss(error: unknown): boolean {
  if (error instanceof NodeFileReadTooLargeError || error instanceof NodeFileNotRegularError) {
    return true
  }
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  // Permission errors persist until file mode changes (which invalidates statFingerprint).
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM'
}

/** Propagate cancellation and WSL gate errors so scans report failures and rejected reads remain retryable. */
export async function readLocalAntigravityHistory(
  path: string,
  signal?: AbortSignal,
  onTransientError?: () => void
): Promise<string | null> {
  try {
    throwIfAiVaultScanCancelled(signal)
    if (!isWslUncPath(path)) {
      const read = await readNodeFileWithinLimit(path, ANTIGRAVITY_INDEX_MAX_BYTES, {
        regularFileOnly: true,
        signal
      })
      return read.buffer.toString('utf8')
    }
    const stats = await wslGatedStat(path, 'scan', signal)
    if (!stats.isFile() || stats.size > ANTIGRAVITY_INDEX_MAX_BYTES) {
      return null
    }
    const input = openTranscriptReadStream(
      path,
      { end: ANTIGRAVITY_INDEX_MAX_BYTES },
      'scan',
      signal
    )
    try {
      return await readBoundedAntigravityIndex(input)
    } finally {
      input.destroy()
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (
      (error instanceof Error && error.name === 'AbortError') ||
      error instanceof WslTranscriptFsError
    ) {
      throw error
    }
    if (!isDeterministicMetadataReadMiss(error)) {
      onTransientError?.()
    }
    return null
  }
}

type AntigravityWorkspaceIndex = AntigravityHistoryIndex & {
  workspaceUriPathById: Map<string, string | null>
  titleById?: Map<string, string>
}

export type AntigravityWorkspaceIndexCache = {
  get(historyPath: string, fingerprint: string): AntigravityWorkspaceIndex | undefined
  set(historyPath: string, fingerprint: string, index: AntigravityWorkspaceIndex): void
}

export type AntigravityWorkspaceResolverOptions = {
  fingerprintMetadata?: (historyPath: string) => Promise<string | null>
  indexCache?: AntigravityWorkspaceIndexCache
  /** Optional scan-local retention cap; callers that enable it should group candidates by root. */
  maxRetainedIndexBytes?: number
  onMetadataReadFailure?: (historyPath: string) => void
  /** Optional targeted reader used only when legacy prompt-only history entries exist for an unparsed backfill row. */
  readOpeningPrompt?: (
    filePath: string,
    onError?: () => void
  ) => Promise<AiVaultSession['antigravityOpeningPrompt']>
  /** Known workspace cwd from Topo's journal for active isolated slot conversations. */
  slotJournalCwd?: (historyPath: string, sessionId: string) => string | null
}

export type AntigravityWorkspaceTarget = Pick<
  AiVaultSession,
  'agent' | 'cwd' | 'filePath' | 'sessionId' | 'antigravityOpeningPrompt'
>

export type AntigravityWorkspaceEnrichOptions = {
  /** Allow legacy transcript opening-prompt reads strictly for unparsed backfill stubs. */
  allowOpeningPromptRead?: boolean
}

export type AntigravityWorkspaceResolver = {
  enrich<T extends AntigravityWorkspaceTarget>(
    session: T,
    historyPath: string,
    options?: AntigravityWorkspaceEnrichOptions
  ): Promise<T>
  metadataTitle?: (historyPath: string, sessionId: string) => Promise<string | null>
}

export type AntigravitySummaryWorkspaceLookup = (
  dbPath: string,
  sessionId: string,
  alreadyResolved: {
    byId: ReadonlyMap<string, string | null>
    workspaceUriPathById: ReadonlyMap<string, string | null>
  },
  historyPath: string
) => Promise<string | null>

export const EMPTY_ALREADY_RESOLVED = {
  byId: new Map<string, string | null>(),
  workspaceUriPathById: new Map<string, string | null>()
}

export function createAntigravityWorkspaceResolver(
  readHistory: (historyPath: string, onTransientError?: () => void) => Promise<string | null>,
  lookupSummaryWorkspace?: AntigravitySummaryWorkspaceLookup,
  options?: AntigravityWorkspaceResolverOptions
): AntigravityWorkspaceResolver {
  const indexes = new Map<string, Promise<AntigravityWorkspaceIndex>>()
  const indexBytes = new Map<string, number>()
  let retainedIndexBytes = 0
  const acpCwds = new Map<string, Promise<string | null>>()

  async function loadWorkspaceIndex(historyPath: string): Promise<AntigravityWorkspaceIndex> {
    const fingerprint = (await options?.fingerprintMetadata?.(historyPath)) ?? null
    const cached = fingerprint !== null ? options?.indexCache?.get(historyPath, fingerprint) : null
    if (cached) {
      return cached
    }
    let readFailed = false
    const onReadError = (): void => {
      readFailed = true
    }
    const index = indexAntigravityHistory(await readHistory(historyPath, onReadError))
    const [metadata = null, projects = null, lastConversations = null] = await Promise.all(
      ['conversation_metadata.json', 'projects.json', 'last_conversations.json'].map((name) =>
        readHistory(antigravityCachePath(historyPath, name), onReadError)
      )
    )
    const { paths, workspaceUriPathById, titleById } = antigravityMetadataWorkspaces(
      { metadata, projects, lastConversations },
      antigravityHomePathsForScanRoot(antigravitySummariesDbPath(historyPath))
    )
    for (const [id, path] of paths) {
      index.byId.set(id, !index.byId.has(id) || index.byId.get(id) === path ? path : null)
    }
    const built: AntigravityWorkspaceIndex = { ...index, workspaceUriPathById, titleById }
    if (readFailed) {
      options?.onMetadataReadFailure?.(historyPath)
    } else if (fingerprint !== null && options?.indexCache && options.fingerprintMetadata) {
      const afterFingerprint = await options.fingerprintMetadata(historyPath)
      if (afterFingerprint === fingerprint) {
        options.indexCache.set(historyPath, fingerprint, built)
      }
    }
    return built
  }

  function memoizeMetadata<V>(
    cache: Map<string, Promise<V>>,
    key: string,
    historyPath: string,
    load: () => Promise<V>
  ): Promise<V> {
    const existing = cache.get(key)
    if (existing) {
      return existing
    }
    // Evict rejected reads so transient WSL failures do not poison later enrichment.
    const pending = load().catch((error: unknown) => {
      if (cache.get(key) === pending) {
        cache.delete(key)
      }
      if (!(error instanceof Error && error.name === 'AbortError')) {
        options?.onMetadataReadFailure?.(historyPath)
      }
      throw error
    })
    cache.set(key, pending)
    if (cache === acpCwds && cache.size > 1_024) {
      cache.delete(cache.keys().next().value!)
    }
    return pending
  }

  async function enrichFromSummary<T extends AntigravityWorkspaceTarget>(
    session: T,
    historyPath: string,
    alreadyResolved: Parameters<AntigravitySummaryWorkspaceLookup>[2]
  ): Promise<T> {
    if (!lookupSummaryWorkspace) {
      return session
    }
    try {
      const summaryWorkspace = await lookupSummaryWorkspace(
        antigravitySummariesDbPath(historyPath),
        session.sessionId,
        alreadyResolved,
        historyPath
      )
      return summaryWorkspace ? { ...session, cwd: summaryWorkspace } : session
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      return session
    }
  }

  const getWorkspaceIndex = (historyPath: string): Promise<AntigravityWorkspaceIndex> =>
    memoizeMetadata(indexes, historyPath, historyPath, () =>
      loadWorkspaceIndex(historyPath).then((built) => {
        if (options?.maxRetainedIndexBytes !== undefined) {
          const bytes = estimateAntigravityWorkspaceIndexBytes(built)
          retainedIndexBytes += bytes - (indexBytes.get(historyPath) ?? 0)
          indexBytes.set(historyPath, bytes)
          while (retainedIndexBytes > options.maxRetainedIndexBytes && indexBytes.size > 1) {
            const oldest = indexBytes.keys().next().value
            if (oldest === undefined || oldest === historyPath) {
              break
            }
            retainedIndexBytes -= indexBytes.get(oldest) ?? 0
            indexBytes.delete(oldest)
            indexes.delete(oldest)
          }
        }
        return built
      })
    )

  return {
    metadataTitle: (historyPath, sessionId) =>
      getWorkspaceIndex(historyPath).then((index) => index.titleById?.get(sessionId) ?? null),
    async enrich(session, historyPath, enrichOptions) {
      if (session.agent !== 'antigravity' || session.cwd) {
        return session
      }
      if (antigravitySessionOrigin(session.filePath) === 'antigravity-acp') {
        const metaPath = antigravityAcpSessionMetadataPath(historyPath, session.sessionId)
        const cwd = await memoizeMetadata(acpCwds, metaPath, historyPath, async () => {
          let readFailed = false
          const raw = await readHistory(metaPath, () => {
            readFailed = true
          })
          if (readFailed) {
            acpCwds.delete(metaPath)
            options?.onMetadataReadFailure?.(historyPath)
          }
          const metadata = parseJsonObject(raw ?? '')
          const resolved = typeof metadata?.cwd === 'string' ? metadata.cwd.trim() : ''
          return resolved && resolved.length <= 4096 ? resolved : null
        })
        return cwd
          ? { ...session, cwd }
          : enrichFromSummary(session, historyPath, EMPTY_ALREADY_RESOLVED)
      }
      if (isAntigravitySessionSlotTranscriptPath(session.filePath)) {
        const cwd = options?.slotJournalCwd?.(historyPath, session.sessionId)
        return cwd
          ? { ...session, cwd }
          : enrichFromSummary(session, historyPath, EMPTY_ALREADY_RESOLVED)
      }
      const resolvedIndex = await getWorkspaceIndex(historyPath)
      const targetSession =
        enrichOptions?.allowOpeningPromptRead === true &&
        session.antigravityOpeningPrompt === undefined &&
        resolvedIndex.hasPromptOnlyEntries &&
        !resolvedIndex.byId.has(session.sessionId) &&
        options?.readOpeningPrompt
          ? {
              ...session,
              antigravityOpeningPrompt: await options.readOpeningPrompt(session.filePath, () =>
                options.onMetadataReadFailure?.(historyPath)
              )
            }
          : session
      const workspace = findAntigravityIndexedWorkspace(targetSession, resolvedIndex)
      if (
        workspace !== null ||
        resolvedIndex.byId.has(session.sessionId) ||
        resolvedIndex.workspaceUriPathById.has(session.sessionId)
      ) {
        return workspace ? { ...session, cwd: workspace } : session
      }
      return enrichFromSummary(session, historyPath, resolvedIndex)
    }
  }
}
