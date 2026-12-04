import {
  ANTIGRAVITY_INDEX_MAX_BYTES,
  antigravityCachePath,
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
  findAntigravityPromptBucketWorkspace,
  indexAntigravityHistory,
  type AntigravityHistoryIndex
} from './antigravity-history-prompt'
import { antigravitySessionOrigin } from '../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { antigravityAcpSessionMetadataPath } from './session-scanner-antigravity-paths'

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
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    if (error instanceof WslTranscriptFsError) {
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
    const fingerprint = options?.fingerprintMetadata
      ? await options.fingerprintMetadata(historyPath)
      : null
    if (fingerprint !== null) {
      const cached = options?.indexCache?.get(historyPath, fingerprint)
      if (cached) {
        return cached
      }
    }
    let readFailed = false
    const onReadError = (): void => {
      readFailed = true
    }
    const history = await readHistory(historyPath, onReadError)
    const index = indexAntigravityHistory(history)
    const [metadata, projects, lastConversations] = await Promise.all(
      ['conversation_metadata.json', 'projects.json', 'last_conversations.json'].map((name) =>
        readHistory(antigravityCachePath(historyPath, name), onReadError)
      )
    )
    const { paths, workspaceUriPathById } = antigravityMetadataWorkspaces({
      metadata: metadata ?? null,
      projects: projects ?? null,
      lastConversations: lastConversations ?? null
    })
    for (const [id, path] of paths) {
      if (!index.byId.has(id)) {
        index.byId.set(id, path)
      } else if (index.byId.get(id) !== path) {
        index.byId.set(id, null)
      }
    }
    const built: AntigravityWorkspaceIndex = { ...index, workspaceUriPathById }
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
      const oldest = cache.keys().next().value
      if (oldest !== undefined) {
        cache.delete(oldest)
      }
    }
    return pending
  }

  return {
    async enrich(session, historyPath, enrichOptions) {
      if (session.agent !== 'antigravity' || session.cwd) {
        return session
      }
      if (antigravitySessionOrigin(session.filePath) === 'antigravity-acp') {
        // The ACP server records each session's cwd beside it and keeps no history.jsonl.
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
        return cwd ? { ...session, cwd } : session
      }
      const resolvedIndex = await memoizeMetadata(indexes, historyPath, historyPath, () =>
        loadWorkspaceIndex(historyPath).then((built) => {
          const maxBytes = options?.maxRetainedIndexBytes
          if (maxBytes !== undefined) {
            const bytes = estimateAntigravityWorkspaceIndexBytes(built)
            const prev = indexBytes.get(historyPath) ?? 0
            indexBytes.set(historyPath, bytes)
            retainedIndexBytes += bytes - prev
            // Always retain the active root for the current scan; evict older sibling roots over budget.
            while (retainedIndexBytes > maxBytes && indexBytes.size > 1) {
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
      const workspace = findAntigravityWorkspace(targetSession, resolvedIndex)
      if (
        workspace !== null ||
        resolvedIndex.byId.has(session.sessionId) ||
        resolvedIndex.workspaceUriPathById.has(session.sessionId) ||
        !lookupSummaryWorkspace
      ) {
        return workspace ? { ...session, cwd: workspace } : session
      }
      try {
        const summaryWorkspace = await lookupSummaryWorkspace(
          antigravitySummariesDbPath(historyPath),
          session.sessionId,
          resolvedIndex,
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
  }
}

function findAntigravityWorkspace(
  session: AntigravityWorkspaceTarget,
  index: AntigravityWorkspaceIndex
): string | null {
  if (index.byId.has(session.sessionId)) {
    return index.byId.get(session.sessionId) ?? null
  }
  // WorkspaceURIs paths are last because they are not canonicalized (/tmp vs /private/tmp).
  return (
    findAntigravityPromptBucketWorkspace(session.antigravityOpeningPrompt, index.byPrompt) ??
    index.workspaceUriPathById.get(session.sessionId) ??
    null
  )
}
