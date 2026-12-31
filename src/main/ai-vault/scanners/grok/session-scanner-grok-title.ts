import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  GROK_CHAT_HISTORY_FILE,
  findGrokSummaryBySessionId,
  isSafeGrokSessionId,
  resolveGrokHomeDir,
  resolveGrokSessionsDir
} from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import {
  grokSummaryPathForTranscript,
  isGrokLegacySummaryPath
} from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { extractString } from '#shared/text/trimmed-string'
import { wslGatedReadFile } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { pathSegments } from '../../discovery/session-file-discovery'
import { asRecord } from '../../parsing/session-record-fields'
import { readGrokAgentHostMetaTitle } from './session-scanner-grok-agent-host-metadata'
import { isInsideGrokAgentHostStore } from './session-scanner-grok-agent-host-paths'
import { grokSummaryNamedTitle } from './session-scanner-grok-parser'

const GROK_AGENT_HOST_DIRS = new Set(['agent-host', 'agent-host-daemon'])
const GROK_SUMMARY_MISS_TTL_MS = 10_000
const GROK_SUMMARY_MISS_CACHE_MAX = 64

// Bound repeated directory scans when a Grok session's summary.json has not been written yet.
const missedSummaryLookups = new Map<string, number>()

export type LocatedGrokTitlePath = {
  path: string
  namedTitle?: string
}

export function grokSummaryPathForPath(filePath: string): string | null {
  if (isInsideGrokAgentHostStore(filePath)) {
    return null
  }
  if (isGrokLegacySummaryPath(filePath)) {
    return filePath
  }
  if (getRuntimePathBasename(filePath) === GROK_CHAT_HISTORY_FILE) {
    return grokSummaryPathForTranscript(filePath)
  }
  return null
}

export function isGrokAgentHostMetaPath(filePath: string): boolean {
  const segments = pathSegments(filePath)
  if (segments.length < 4) {
    return false
  }
  const fileName = segments.at(-1)
  const sessionId = segments.at(-2)
  const sessionsDir = segments.at(-3)
  const hostDir = segments.at(-4)
  return (
    fileName?.toLowerCase() === 'meta.json' &&
    Boolean(sessionId && isSafeGrokSessionId(sessionId)) &&
    sessionsDir?.toLowerCase() === 'sessions' &&
    Boolean(hostDir && GROK_AGENT_HOST_DIRS.has(hostDir.toLowerCase()))
  )
}

export async function readGrokSummaryNamedTitle(
  summaryPath: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) {
    return null
  }
  try {
    const content = await wslGatedReadFile(summaryPath, 'utf-8', 'scan', signal)
    if (signal?.aborted) {
      return null
    }
    const record = asRecord(JSON.parse(content) as unknown)
    if (!record) {
      return null
    }
    const summaryId = extractString(asRecord(record.info)?.id) ?? pathSegments(summaryPath).at(-2)
    if (summaryId && summaryId !== sessionId) {
      return null
    }
    return grokSummaryNamedTitle(record)
  } catch {
    return null
  }
}

export async function locateGrokSessionTitlePath(
  sessionId: string,
  signal?: AbortSignal
): Promise<LocatedGrokTitlePath | null> {
  const trimmedId = sessionId.trim()
  if (!isSafeGrokSessionId(trimmedId) || signal?.aborted) {
    return null
  }

  const grokHome = resolveGrokHomeDir()
  const defaultHome = join(homedir(), '.grok')
  const metaPaths = [join(grokHome, 'agent-host', 'sessions', trimmedId, 'meta.json')]
  const daemonMetaPath = join(defaultHome, 'agent-host-daemon', 'sessions', trimmedId, 'meta.json')
  if (!metaPaths.includes(daemonMetaPath)) {
    metaPaths.push(daemonMetaPath)
  }

  for (const metaPath of metaPaths) {
    if (signal?.aborted) {
      return null
    }
    const meta = await readGrokAgentHostMetaTitle(metaPath, trimmedId, signal)
    if (signal?.aborted) {
      return null
    }
    if (meta.found) {
      return meta.title ? { path: metaPath, namedTitle: meta.title } : { path: metaPath }
    }
  }

  const sessionsDir = resolveGrokSessionsDir()
  const missKey = `${sessionsDir}\0${trimmedId}`
  const missedAt = missedSummaryLookups.get(missKey)
  if (missedAt !== undefined) {
    if (Date.now() - missedAt < GROK_SUMMARY_MISS_TTL_MS) {
      return null
    }
    missedSummaryLookups.delete(missKey)
  }

  const summaryPath = await findGrokSummaryBySessionId(sessionsDir, trimmedId)
  if (signal?.aborted) {
    return null
  }
  if (summaryPath) {
    missedSummaryLookups.delete(missKey)
    return { path: summaryPath }
  }

  recordMissedSummaryLookup(missKey)
  return null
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
