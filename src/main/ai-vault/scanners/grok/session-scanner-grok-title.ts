import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  GROK_CHAT_HISTORY_FILE,
  findGrokSummaryBySessionId,
  isSafeGrokSessionId,
  resolveGrokHomeDir,
  resolveGrokSessionsDir
} from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import type { AiVaultSessionTitleRequest } from '#shared/ai-vault/contracts/ai-vault-session-title'
import {
  grokSummaryPathForTranscript,
  isGrokLegacySummaryPath
} from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { extractString } from '#shared/text/trimmed-string'
import {
  wslGatedLstat,
  wslGatedReadFile
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { pathSegments } from '../../discovery/session-file-discovery'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import type { SessionSidecarObservation } from '../../parse-cache/session-sidecar-stat'
import { asRecord } from '../../parsing/session-record-fields'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import type { CachedAiVaultSessionTitle } from '../../session-titles/session-title-file-reader'
import {
  GROK_AGENT_HOST_DIRS,
  grokAgentHostMetadataPath,
  isInsideGrokAgentHostStore
} from './session-scanner-grok-agent-host-paths'
import { grokSummaryNamedTitle } from './session-scanner-grok-parser'

// Exceeds the 10s local / 20s remote title refresh interval so missing sessions do not rescan each poll.
const GROK_SUMMARY_MISS_TTL_MS = 60_000
const GROK_SUMMARY_MISS_CACHE_MAX = 64

const missedSummaryLookups = new Map<string, number>()

type JsonFileRead =
  | { status: 'ok'; record: Record<string, unknown>; sidecar: SessionSidecarObservation }
  | { status: 'absent'; sidecar: 'none' }
  | { status: 'error'; sidecar: 'unknown' }

type GrokTitleResolution =
  | { kind: 'resolved'; title: string; cachePath: string }
  | { kind: 'parse'; filePath: string; sidecar?: SessionSidecarObservation }
  | { kind: 'fallback-cache' }
  | { kind: 'none' }

export function grokSummaryPathForPath(filePath: string): string | null {
  if (isInsideGrokAgentHostStore(filePath)) {
    return null
  }
  if (isGrokLegacySummaryPath(filePath)) {
    return filePath
  }
  return getRuntimePathBasename(filePath) === GROK_CHAT_HISTORY_FILE
    ? grokSummaryPathForTranscript(filePath)
    : null
}

export function isGrokAgentHostMetaPath(filePath: string): boolean {
  const segments = pathSegments(filePath)
  const sessionId = segments.at(-2)
  const hostDir = segments.at(-4)
  return (
    segments.length >= 4 &&
    segments.at(-1)?.toLowerCase() === 'meta.json' &&
    Boolean(sessionId && isSafeGrokSessionId(sessionId)) &&
    segments.at(-3)?.toLowerCase() === 'sessions' &&
    Boolean(hostDir && GROK_AGENT_HOST_DIRS.includes(hostDir.toLowerCase()))
  )
}

async function readRegularJsonRecord(
  filePath: string,
  signal?: AbortSignal
): Promise<JsonFileRead> {
  if (signal?.aborted) {
    return { status: 'error', sidecar: 'unknown' }
  }
  try {
    const stats = await wslGatedLstat(filePath, 'scan', signal)
    if (!stats.isFile()) {
      return { status: 'absent', sidecar: 'none' }
    }
    const sidecar: SessionSidecarObservation = {
      path: filePath,
      mtimeMs: stats.mtimeMs,
      sizeBytes: stats.size
    }
    const content = await wslGatedReadFile(filePath, 'utf-8', 'scan', signal)
    const record = signal?.aborted ? null : asRecord(JSON.parse(content) as unknown)
    return record ? { status: 'ok', record, sidecar } : { status: 'error', sidecar: 'unknown' }
  } catch (error) {
    if (!signal?.aborted && isMissingTranscriptPathError(error)) {
      return { status: 'absent', sidecar: 'none' }
    }
    return { status: 'error', sidecar: 'unknown' }
  }
}

async function readMetaTitle(metaPath: string, sessionId: string, signal?: AbortSignal) {
  const read = await readRegularJsonRecord(metaPath, signal)
  if (read.status !== 'ok') {
    return { status: read.status, sidecar: read.sidecar } as const
  }
  if (read.record.sessionId !== sessionId) {
    return { status: 'absent' as const, sidecar: read.sidecar }
  }
  const title = normalizeTitleText(extractString(read.record.title) ?? '')
  return title
    ? { status: 'named' as const, title, sidecar: read.sidecar }
    : { status: 'untitled' as const, sidecar: read.sidecar }
}

async function locatePathlessGrokTitle(
  sessionId: string,
  signal?: AbortSignal
): Promise<GrokTitleResolution> {
  const trimmedId = sessionId.trim()
  if (!isSafeGrokSessionId(trimmedId) || signal?.aborted) {
    return { kind: 'none' }
  }
  const metaPaths = [
    join(resolveGrokHomeDir(), 'agent-host', 'sessions', trimmedId, 'meta.json'),
    join(homedir(), '.grok', 'agent-host-daemon', 'sessions', trimmedId, 'meta.json')
  ]
  for (const metaPath of metaPaths) {
    const meta = await readMetaTitle(metaPath, trimmedId, signal)
    if (signal?.aborted) {
      return { kind: 'none' }
    }
    if (meta.status === 'named') {
      return { kind: 'resolved', title: meta.title, cachePath: metaPath }
    }
    if (meta.status === 'untitled') {
      return { kind: 'none' }
    }
  }

  const sessionsDir = resolveGrokSessionsDir()
  const missKey = `${sessionsDir}\0${trimmedId}`
  const missedAt = missedSummaryLookups.get(missKey)
  if (missedAt !== undefined && Date.now() - missedAt < GROK_SUMMARY_MISS_TTL_MS) {
    return { kind: 'none' }
  }
  missedSummaryLookups.delete(missKey)

  const summaryPath = await findGrokSummaryBySessionId(sessionsDir, trimmedId)
  if (signal?.aborted || !summaryPath) {
    if (!signal?.aborted) {
      recordMissedSummaryLookup(missKey)
    }
    return { kind: 'none' }
  }
  return resolveGrokPathTitle(summaryPath, trimmedId, null, signal)
}

async function resolveGrokPathTitle(
  filePath: string,
  sessionId: string,
  cached: CachedAiVaultSessionTitle | null,
  signal?: AbortSignal
): Promise<GrokTitleResolution> {
  if (isGrokAgentHostMetaPath(filePath)) {
    const meta = await readMetaTitle(filePath, sessionId, signal)
    if (signal?.aborted) {
      return { kind: 'none' }
    }
    return meta.status === 'named'
      ? { kind: 'resolved', title: meta.title, cachePath: filePath }
      : { kind: 'fallback-cache' }
  }

  const agentHostMetaPath = grokAgentHostMetadataPath(filePath)
  if (agentHostMetaPath) {
    const meta = await readMetaTitle(agentHostMetaPath, sessionId, signal)
    if (signal?.aborted) {
      return { kind: 'none' }
    }
    if (meta.status === 'named') {
      return { kind: 'resolved', title: meta.title, cachePath: filePath }
    }
    if (meta.status === 'error' && cached?.kind === 'named') {
      return { kind: 'fallback-cache' }
    }
    return { kind: 'parse', filePath, sidecar: meta.sidecar }
  }

  const summaryPath = grokSummaryPathForPath(filePath)
  if (!summaryPath) {
    return { kind: 'fallback-cache' }
  }
  const read = await readRegularJsonRecord(summaryPath, signal)
  if (signal?.aborted) {
    return { kind: 'none' }
  }
  if (read.status === 'ok') {
    const summaryId =
      extractString(asRecord(read.record.info)?.id) ?? pathSegments(summaryPath).at(-2)
    const title = summaryId === sessionId ? grokSummaryNamedTitle(read.record) : null
    if (title) {
      return { kind: 'resolved', title, cachePath: summaryPath }
    }
  } else if (read.status === 'error' && cached?.kind === 'named') {
    return { kind: 'fallback-cache' }
  }
  return { kind: 'parse', filePath: summaryPath }
}

export function resolveGrokSessionTitleRequest(
  request: AiVaultSessionTitleRequest,
  cached: CachedAiVaultSessionTitle | null,
  signal?: AbortSignal
): Promise<GrokTitleResolution> {
  const path = request.transcriptPath?.trim() || cached?.transcriptPath?.trim()
  if (path) {
    return resolveGrokPathTitle(path, request.sessionId, cached, signal)
  }
  return cached
    ? Promise.resolve({ kind: 'fallback-cache' })
    : locatePathlessGrokTitle(request.sessionId, signal)
}

function recordMissedSummaryLookup(key: string): void {
  missedSummaryLookups.delete(key)
  missedSummaryLookups.set(key, Date.now())
  while (missedSummaryLookups.size > GROK_SUMMARY_MISS_CACHE_MAX) {
    const oldest = missedSummaryLookups.keys().next().value
    if (oldest === undefined) {
      break
    }
    missedSummaryLookups.delete(oldest)
  }
}
