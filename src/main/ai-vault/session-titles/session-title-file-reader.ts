import { wslGatedLstat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  AI_VAULT_SESSION_TITLE_REQUEST_MAX_COUNT,
  generatedSessionTitle,
  type AiVaultSessionTitle,
  type AiVaultSessionTitleRequest,
  type AiVaultSessionTitlesResult
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import { parseAgentSessionFileCached } from '../parse-cache/session-scanner-parse-cache'
import type { SessionSidecarObservation } from '../parse-cache/session-sidecar-stat'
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
import { resolveGrokSessionTitleRequest } from '../scanners/grok/session-scanner-grok-title'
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

function cacheNamedTitle(
  request: AiVaultSessionTitleRequest,
  title: string,
  cache?: AiVaultSessionTitleCache,
  transcriptPath?: string
): AiVaultSessionTitle {
  const resolved: AiVaultSessionTitle = {
    agent: request.agent,
    sessionId: request.sessionId,
    title,
    kind: 'named'
  }
  cache?.set(transcriptPath ? { ...resolved, transcriptPath } : resolved)
  return resolved
}

async function readNamedIndexTitle(
  request: AiVaultSessionTitleRequest,
  transcriptPath: string,
  signal: AbortSignal | undefined,
  summaryTitles: AntigravitySummaryTitleLookup | undefined
): Promise<string | null> {
  if (request.agent === 'codex') {
    const home = codexHomeFromSessionFilePath(transcriptPath)
    return home ? ((await readCodexSessionIndexTitles(home)).get(request.sessionId) ?? null) : null
  }
  if (request.agent !== 'antigravity') {
    return null
  }
  const summariesDbPath = summaryTitles
    ? antigravitySummariesDbPathFromTranscriptPath(transcriptPath)
    : null
  if (summariesDbPath && summaryTitles) {
    // `agy /resume` F2 renames update only `conversation_summaries.db`, so it outranks `conversation_metadata.json`.
    const title = await summaryTitles(summariesDbPath, request.sessionId)
    if (title || signal?.aborted) {
      return signal?.aborted ? null : title
    }
  }
  const metadataPath = antigravityMetadataCachePathFromTranscriptPath(transcriptPath)
  if (!metadataPath) {
    return null
  }
  return (await readAntigravityMetadataTitles(metadataPath, signal)).get(request.sessionId) ?? null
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
  try {
    let effectivePath = request.transcriptPath?.trim() ?? ''
    let sidecar: SessionSidecarObservation | undefined
    if (request.agent === 'grok') {
      const cached = cache?.get(request) ?? null
      const grok = await resolveGrokSessionTitleRequest(request, cached, signal)
      if (signal?.aborted || grok.kind === 'none') {
        return null
      }
      if (grok.kind === 'resolved') {
        return cacheNamedTitle(request, grok.title, cache, grok.cachePath)
      }
      if (grok.kind === 'fallback-cache') {
        return cachedSessionTitle(request, cache)
      }
      effectivePath = grok.filePath
      sidecar = grok.sidecar
    } else if (!effectivePath) {
      const cached = cache?.get(request)
      if (!cached) {
        return null
      }
      const { transcriptPath: cachedPath, ...title } = cached
      // Why: History caches titles from parse rows saved before titles carried a kind; reading that
      // transcript here classifies it once (the result replaces the cached entry, so this cannot repeat).
      // A failed reread (a stalled WSL distro) still returns the cached title, unclassified.
      return !title.kind && cachedPath
        ? ((await readOneTitle(
            { ...request, transcriptPath: cachedPath },
            signal,
            cache,
            summaryTitles
          )) ?? title)
        : title
    }
    const indexedTitle = await readNamedIndexTitle(request, effectivePath, signal, summaryTitles)
    if (signal?.aborted) {
      return null
    }
    if (indexedTitle) {
      return cacheNamedTitle(request, indexedTitle, cache)
    }
    const stats = await wslGatedLstat(effectivePath, 'scan', signal)
    if (signal?.aborted) {
      return null
    }
    if (!stats.isFile()) {
      return cachedSessionTitle(request, cache)
    }
    // Preserve observed agent-host sidecar stats so History scans and title reads share parse-cache keys.
    const candidate = {
      agent: request.agent,
      // A busy writer could otherwise keep extending the read and hold up History scans.
      limitToStatSize: true,
      file: {
        path: effectivePath,
        mtimeMs: stats.mtimeMs,
        modifiedAt: stats.mtime.toISOString(),
        sizeBytes: stats.size,
        ...(sidecar !== undefined ? { sidecar } : {})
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
    // Unclassified titles and Grok's pathless hook sessions keep their path so later id-only requests can reread them.
    cache?.set(
      title.kind && request.agent !== 'grok' ? title : { ...title, transcriptPath: effectivePath }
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
