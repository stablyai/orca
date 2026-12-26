// Discovers and validates agy transcript sources (monolithic and chunked) with hard bounds.

import type { BigIntStats } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  antigravityConversationIdFromTranscriptPath,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName
} from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { isAntigravityAgyOrcaAccountHome } from '../orca-home/antigravity-agy-orca-home'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot
} from '../sessions/antigravity-session-store'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'

const AGY_CLI_HOME = 'antigravity-cli'
const FULL_TRANSCRIPT = 'transcript_full.jsonl'
const COMPACT_TRANSCRIPT = 'transcript.jsonl'
const MAX_TRANSCRIPT_CHUNKS = 256

export type AntigravityTranscriptSource = {
  files: readonly string[]
  chunkDir?: string
  isFullTranscript: boolean
  /** True only for the highest-priority full monolithic file so cache hits cannot mask a newer preferred source. */
  isTopPriority: boolean
  stamp: string
  cacheKey: string
}

export type FindAntigravityTranscriptResult =
  | { kind: 'found'; source: AntigravityTranscriptSource }
  | { kind: 'missing' }
  | { kind: 'too-large'; cacheKey: string }

/** Collects I/O errors other than absence, so a caller can tell "no transcript" from "unreadable". */
export type AntigravityDiscoveryIoErrors = { first: unknown }

function noteUnlessAbsent(error: unknown, ioErrors?: AntigravityDiscoveryIoErrors): null {
  const code = errnoCodeOrUnknown(error)
  if (ioErrors && ioErrors.first === undefined && code !== 'ENOENT' && code !== 'ENOTDIR') {
    ioErrors.first = error
  }
  return null
}

async function statWithSignal(
  filePath: string,
  signal: AbortSignal,
  ioErrors?: AntigravityDiscoveryIoErrors
) {
  signal.throwIfAborted()
  return waitForPromiseWithSignal(
    stat(filePath, { bigint: true }).catch((error) => noteUnlessAbsent(error, ioErrors)),
    signal
  )
}

async function listChunkNames(
  chunkDir: string,
  signal: AbortSignal,
  ioErrors?: AntigravityDiscoveryIoErrors
): Promise<string[] | 'too-large' | null> {
  signal.throwIfAborted()
  const entries = await waitForPromiseWithSignal(
    readdir(chunkDir, { withFileTypes: true }).catch((error) => noteUnlessAbsent(error, ioErrors)),
    signal
  )
  if (!entries) {
    return null
  }
  const names: string[] = []
  for (const entry of entries) {
    if (entry.isFile() && isAntigravityChunkFileName(entry.name)) {
      names.push(entry.name)
      if (names.length > MAX_TRANSCRIPT_CHUNKS) {
        return 'too-large'
      }
    }
  }
  if (names.length === 0) {
    return null
  }
  return names.sort(compareAntigravityChunkFileNames)
}

export function formatAntigravityFileStamp(
  info: Pick<BigIntStats, 'size' | 'mtimeNs' | 'ctimeNs' | 'ino'>
): string {
  return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`
}

async function computeFilesStamp(
  files: readonly string[],
  signal: AbortSignal,
  ioErrors?: AntigravityDiscoveryIoErrors
): Promise<string | null> {
  const parts: string[] = []
  for (const filePath of files) {
    const info = await statWithSignal(filePath, signal, ioErrors)
    if (!info?.isFile()) {
      return null
    }
    parts.push(formatAntigravityFileStamp(info))
  }
  return parts.join('|')
}

/** Recomputes a source's stamp, including verifying chunk directory membership has not changed. */
export async function revalidateAntigravitySourceStamp(
  source: AntigravityTranscriptSource,
  signal: AbortSignal
): Promise<string | null> {
  if (source.chunkDir) {
    const names = await listChunkNames(source.chunkDir, signal)
    if (!names || names === 'too-large' || names.length !== source.files.length) {
      return null
    }
    for (let index = 0; index < names.length; index++) {
      if (join(source.chunkDir, names[index]!) !== source.files[index]) {
        return null
      }
    }
  }
  return computeFilesStamp(source.files, signal)
}

async function probeLogsDir(
  logs: string,
  providerSessionId: string,
  isFullTranscript: boolean,
  isPrimaryDir: boolean,
  signal: AbortSignal,
  ioErrors?: AntigravityDiscoveryIoErrors
): Promise<FindAntigravityTranscriptResult | null> {
  const monoName = isFullTranscript ? FULL_TRANSCRIPT : COMPACT_TRANSCRIPT
  const filePath = join(logs, monoName)
  if (antigravityConversationIdFromTranscriptPath(filePath) === providerSessionId) {
    const stamp = await computeFilesStamp([filePath], signal, ioErrors)
    if (stamp !== null) {
      return {
        kind: 'found',
        source: {
          files: [filePath],
          isFullTranscript,
          isTopPriority: isFullTranscript && isPrimaryDir,
          stamp,
          cacheKey: filePath
        }
      }
    }
  }
  const chunkDir = join(logs, 'chunks', isFullTranscript ? 'transcript_full' : 'transcript')
  const names = await listChunkNames(chunkDir, signal, ioErrors)
  if (names === 'too-large') {
    return { kind: 'too-large', cacheKey: chunkDir }
  }
  if (!names) {
    return null
  }
  const files = names.map((name) => join(chunkDir, name))
  if (
    files.some((file) => antigravityConversationIdFromTranscriptPath(file) !== providerSessionId)
  ) {
    return null
  }
  const stamp = await computeFilesStamp(files, signal, ioErrors)
  if (stamp === null) {
    return null
  }
  return {
    kind: 'found',
    source: {
      files,
      chunkDir,
      isFullTranscript,
      isTopPriority: false,
      stamp,
      cacheKey: `${chunkDir}#${names.length}`
    }
  }
}

export async function findAntigravityTranscriptSource(
  record: StructuredAgentSessionGoneRun['record'],
  providerSessionId: string,
  signal: AbortSignal,
  options?: { rejectOnIoError?: boolean }
): Promise<FindAntigravityTranscriptResult> {
  const ioErrors: AntigravityDiscoveryIoErrors | undefined = options?.rejectOnIoError
    ? { first: undefined }
    : undefined
  const logDirs: string[] = []
  const seenDirs = new Set<string>()
  const addLogsDir = (appDataDir: string) => {
    const logs = join(appDataDir, 'brain', providerSessionId, '.system_generated', 'logs')
    if (!seenDirs.has(logs)) {
      seenDirs.add(logs)
      logDirs.push(logs)
    }
  }
  const userDataPath = getProfileUserDataPath()
  if (record.sessionId) {
    addLogsDir(antigravitySessionSlotDir(userDataPath, record.sessionId))
  }
  const addHome = (home: StructuredAgentSessionGoneRun['record']['accountHome'] | undefined) => {
    if (!home || !isLegacyAgentSessionAccountHome(home)) {
      return
    }
    const trimmed = home.path.trim()
    if (!trimmed) {
      return
    }
    if (record.sessionId) {
      addLogsDir(resolveAntigravitySessionSlot(userDataPath, record.sessionId, trimmed).slotDir)
    }
    const primary = isAntigravityAgyOrcaAccountHome(home) ? ANTIGRAVITY_ACP_HOME : AGY_CLI_HOME
    const fallback = primary === ANTIGRAVITY_ACP_HOME ? AGY_CLI_HOME : ANTIGRAVITY_ACP_HOME
    for (const appDataDir of [primary, fallback]) {
      addLogsDir(join(trimmed, appDataDir))
    }
  }
  addHome(record.launchedAccount?.accountHome)
  addHome(record.accountHome)

  // Prefer full transcripts across all candidate dirs; keep probing past an oversized full candidate
  // before falling back, and never let a compact source override an oversized full transcript.
  let oversizedFull: Extract<FindAntigravityTranscriptResult, { kind: 'too-large' }> | null = null
  for (const [index, logs] of logDirs.entries()) {
    const result = await probeLogsDir(logs, providerSessionId, true, index === 0, signal, ioErrors)
    if (result?.kind === 'found') {
      return result
    }
    if (result?.kind === 'too-large' && !oversizedFull) {
      oversizedFull = result
    }
  }
  if (oversizedFull) {
    return oversizedFull
  }
  let oversizedCompact: Extract<FindAntigravityTranscriptResult, { kind: 'too-large' }> | null =
    null
  for (const logs of logDirs) {
    const result = await probeLogsDir(logs, providerSessionId, false, false, signal, ioErrors)
    if (result?.kind === 'found') {
      // A full transcript that could not be read may hold steps this compact one lacks.
      if (ioErrors?.first !== undefined) {
        throw ioErrors.first
      }
      return result
    }
    if (result?.kind === 'too-large' && !oversizedCompact) {
      oversizedCompact = result
    }
  }
  if (!oversizedCompact && ioErrors?.first !== undefined) {
    throw ioErrors.first
  }
  return oversizedCompact ?? { kind: 'missing' }
}
