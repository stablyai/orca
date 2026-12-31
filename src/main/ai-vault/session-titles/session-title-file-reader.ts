import { wslGatedLstat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  AI_VAULT_SESSION_TITLE_REQUEST_MAX_COUNT,
  generatedSessionTitle,
  type AiVaultSessionTitle,
  type AiVaultSessionTitleRequest,
  type AiVaultSessionTitlesResult
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import { parseAgentSessionFileCached } from '../parse-cache/session-scanner-parse-cache'
import { withSessionParseCacheTrace } from '../parse-cache/session-parse-cache-trace'

import {
  codexHomeFromSessionFilePath,
  readCodexSessionIndexTitles,
  withCodexSessionIndexTitles
} from '../scanners/codex/session-scanner-codex-title-index'
import {
  antigravityMetadataCachePathFromTranscriptPath,
  antigravitySummariesDbPathFromTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import {
  readAntigravityMetadataTitles,
  withAntigravityMetadataTitles
} from '../scanners/antigravity/session-scanner-antigravity-title-index'
import { readGrokAgentHostMetaTitle } from '../scanners/grok/session-scanner-grok-agent-host-metadata'
import { grokAgentHostMetadataPath } from '../scanners/grok/session-scanner-grok-agent-host-paths'
import {
  grokSummaryPathForPath,
  isGrokAgentHostMetaPath,
  locateGrokSessionTitlePath,
  readGrokSummaryNamedTitle
} from '../scanners/grok/session-scanner-grok-title'
import {
  createAntigravitySummaryTitleLookup,
  type AntigravitySummaryTitleLookup
} from './session-title-antigravity-summary-titles'

const TITLE_PARSE_CONCURRENCY = 4

/** A title the scanner already saw, with its transcript when the title's kind is not known yet. */
export type CachedAiVaultSessionTitle = AiVaultSessionTitle & { transcriptPath?: string }

export type AiVaultSessionTitleCache = {
  get(request: AiVaultSessionTitleRequest): CachedAiVaultSessionTitle | null
  set(title: CachedAiVaultSessionTitle): void
}

function cachedSessionTitle(
  request: AiVaultSessionTitleRequest,
  cache?: AiVaultSessionTitleCache
): AiVaultSessionTitle | null {
  const cached = cache?.get(request)
  if (!cached) {
    return null
  }
  const { transcriptPath: _transcriptPath, ...title } = cached
  return title
}

async function readOneTitle(
  request: AiVaultSessionTitleRequest,
  signal: AbortSignal | undefined,
  cache?: AiVaultSessionTitleCache,
  summaryTitles?: AntigravitySummaryTitleLookup
): Promise<AiVaultSessionTitle | null> {
  if (signal?.aborted) {
    return null
  }
  const transcriptPath = request.transcriptPath?.trim()
  if (!transcriptPath) {
    const cached = cache?.get(request)
    if (cached) {
      const { transcriptPath: cachedPath, ...title } = cached
      const trimmedCachedPath = cachedPath?.trim()
      // Why: History caches titles from parse rows saved before titles carried a kind; reading that
      // transcript here classifies it once (the result replaces the cached entry, so this cannot repeat).
      // Grok hooks omit transcriptPath, so refreshes keep their located path to pick up generated_title later.
      // A failed reread (a stalled WSL distro) still returns the cached title, unclassified.
      return trimmedCachedPath && (!title.kind || request.agent === 'grok')
        ? ((await readOneTitle(
            { ...request, transcriptPath: trimmedCachedPath },
            signal,
            cache,
            summaryTitles
          )) ?? title)
        : title
    }
    if (request.agent === 'grok') {
      const located = await locateGrokSessionTitlePath(request.sessionId, signal)
      if (signal?.aborted || !located) {
        return null
      }
      if (located.namedTitle) {
        const resolved: AiVaultSessionTitle = {
          agent: 'grok',
          sessionId: request.sessionId,
          title: located.namedTitle,
          kind: 'named'
        }
        cache?.set({ ...resolved, transcriptPath: located.path })
        return resolved
      }
      return readOneTitle(
        { ...request, transcriptPath: located.path },
        signal,
        cache,
        summaryTitles
      )
    }
    return null
  }
  try {
    const home = request.agent === 'codex' ? codexHomeFromSessionFilePath(transcriptPath) : null
    if (home) {
      const title = (await readCodexSessionIndexTitles(home)).get(request.sessionId)
      if (signal?.aborted) {
        return null
      }
      if (title) {
        const resolved: AiVaultSessionTitle = {
          agent: request.agent,
          sessionId: request.sessionId,
          title,
          kind: 'named'
        }
        cache?.set(resolved)
        return resolved
      }
    }
    const antigravitySummariesDbPath =
      request.agent === 'antigravity' && summaryTitles
        ? antigravitySummariesDbPathFromTranscriptPath(transcriptPath)
        : null
    if (antigravitySummariesDbPath && summaryTitles) {
      // `agy /resume` F2 renames update only `conversation_summaries.db`, so it outranks `conversation_metadata.json`.
      const title = await summaryTitles(antigravitySummariesDbPath, request.sessionId)
      if (signal?.aborted) {
        return null
      }
      if (title) {
        const resolved: AiVaultSessionTitle = {
          agent: request.agent,
          sessionId: request.sessionId,
          title,
          kind: 'named'
        }
        cache?.set(resolved)
        return resolved
      }
    }
    const antigravityMetadataPath =
      request.agent === 'antigravity'
        ? antigravityMetadataCachePathFromTranscriptPath(transcriptPath)
        : null
    if (antigravityMetadataPath) {
      const title = (await readAntigravityMetadataTitles(antigravityMetadataPath, signal)).get(
        request.sessionId
      )
      if (signal?.aborted) {
        return null
      }
      if (title) {
        const resolved: AiVaultSessionTitle = {
          agent: request.agent,
          sessionId: request.sessionId,
          title,
          kind: 'named'
        }
        cache?.set(resolved)
        return resolved
      }
    }
    let effectiveTranscriptPath = transcriptPath
    if (request.agent === 'grok') {
      if (isGrokAgentHostMetaPath(transcriptPath)) {
        const meta = await readGrokAgentHostMetaTitle(transcriptPath, request.sessionId, signal)
        if (signal?.aborted) {
          return null
        }
        if (meta.title) {
          const resolved: AiVaultSessionTitle = {
            agent: 'grok',
            sessionId: request.sessionId,
            title: meta.title,
            kind: 'named'
          }
          cache?.set({ ...resolved, transcriptPath })
          return resolved
        }
        return cachedSessionTitle(request, cache)
      }
      const agentHostMetaPath = grokAgentHostMetadataPath(transcriptPath)
      if (agentHostMetaPath) {
        const meta = await readGrokAgentHostMetaTitle(agentHostMetaPath, request.sessionId, signal)
        if (signal?.aborted) {
          return null
        }
        if (meta.title) {
          const resolved: AiVaultSessionTitle = {
            agent: 'grok',
            sessionId: request.sessionId,
            title: meta.title,
            kind: 'named'
          }
          cache?.set({ ...resolved, transcriptPath })
          return resolved
        }
      } else {
        const summaryPath = grokSummaryPathForPath(transcriptPath)
        if (!summaryPath) {
          return cachedSessionTitle(request, cache)
        }
        effectiveTranscriptPath = summaryPath
        const namedTitle = await readGrokSummaryNamedTitle(summaryPath, request.sessionId, signal)
        if (signal?.aborted) {
          return null
        }
        if (namedTitle) {
          const resolved: AiVaultSessionTitle = {
            agent: 'grok',
            sessionId: request.sessionId,
            title: namedTitle,
            kind: 'named'
          }
          cache?.set({ ...resolved, transcriptPath: summaryPath })
          return resolved
        }
      }
    }
    const stats = await wslGatedLstat(effectiveTranscriptPath, 'scan', signal)
    if (signal?.aborted) {
      return null
    }
    if (!stats.isFile()) {
      return cachedSessionTitle(request, cache)
    }
    // Raw lstat matches scanner keys for providers without sidecar content dependencies: Claude, Codex, Antigravity, and legacy Grok.
    const candidate = {
      agent: request.agent,
      // A busy writer could otherwise keep extending the read and hold up History scans.
      limitToStatSize: true,
      file: {
        path: effectiveTranscriptPath,
        mtimeMs: stats.mtimeMs,
        modifiedAt: stats.mtime.toISOString(),
        sizeBytes: stats.size
      },
      codexHome: null
    }
    let session = await parseAgentSessionFileCached(
      candidate,
      process.platform,
      undefined,
      undefined,
      signal
    )
    // Why: entries cached before titles carried their kind would rank every name as a stand-in; reread
    // such a transcript once so the cache learns the kind, instead of invalidating every cached session.
    if (
      session?.agent === request.agent &&
      session.sessionId === request.sessionId &&
      !session.titleKind &&
      !signal?.aborted
    ) {
      // A failed reread keeps the first result, unclassified.
      session =
        (await parseAgentSessionFileCached(
          candidate,
          process.platform,
          undefined,
          'whole',
          signal
        ).catch(() => null)) ?? session
    }
    if (
      signal?.aborted ||
      session?.agent !== request.agent ||
      session.sessionId !== request.sessionId ||
      !session.title.trim()
    ) {
      return null
    }
    const title: AiVaultSessionTitle = {
      agent: request.agent,
      sessionId: request.sessionId,
      title: session.title.trim(),
      ...(session.titleKind ? { kind: session.titleKind } : {})
    }
    // An unclassified title (or Grok's pathless hook session) keeps its path so later id-only requests can reread it.
    cache?.set(
      title.kind && request.agent !== 'grok'
        ? title
        : { ...title, transcriptPath: effectiveTranscriptPath }
    )
    return title
  } catch {
    // Fall back to a warm History title if the transcript path disappears or fails to read after access checks.
    return signal?.aborted ? null : cachedSessionTitle(request, cache)
  }
}

export function readAiVaultSessionTitlesFromFiles(
  requests: AiVaultSessionTitleRequest[],
  options: { cache?: AiVaultSessionTitleCache; signal?: AbortSignal } = {}
): Promise<AiVaultSessionTitlesResult> {
  return withCodexSessionIndexTitles(() =>
    withAntigravityMetadataTitles(() =>
      withSessionParseCacheTrace('titles', () => readSessionTitles(requests, options))
    )
  )
}

async function readSessionTitles(
  requests: AiVaultSessionTitleRequest[],
  options: { cache?: AiVaultSessionTitleCache; signal?: AbortSignal } = {}
): Promise<AiVaultSessionTitlesResult> {
  const bounded = requests.slice(0, AI_VAULT_SESSION_TITLE_REQUEST_MAX_COUNT)
  // Why: an id-only request recovers its transcript path from the cache below, so register that path too.
  const summaryTitles = createAntigravitySummaryTitleLookup(
    bounded.map((request) => {
      if (request.transcriptPath?.trim()) {
        return request
      }
      const cachedPath = options.cache?.get(request)?.transcriptPath
      return cachedPath ? { ...request, transcriptPath: cachedPath } : request
    }),
    options.signal
  )
  const resolved: (AiVaultSessionTitle | null)[] = Array.from(
    { length: bounded.length },
    () => null
  )
  let nextIndex = 0
  const parseNext = async (): Promise<void> => {
    while (nextIndex < bounded.length && !options.signal?.aborted) {
      const index = nextIndex++
      resolved[index] = await readOneTitle(
        bounded[index]!,
        options.signal,
        options.cache,
        summaryTitles
      )
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(TITLE_PARSE_CONCURRENCY, bounded.length) }, parseNext)
  )
  return {
    titles: resolved.filter(
      (title): title is AiVaultSessionTitle =>
        // History's "<Agent> <id prefix>" placeholder names nothing; the tab keeps the agent's live title.
        title !== null && title.title !== generatedSessionTitle(title.agent, title.sessionId)
    )
  }
}
