// Discovers and validates agy transcript sources (monolithic and chunked) with hard bounds.

import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { openDirectory, type DirectoryHandle } from '../../shared/open-directory'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  antigravityConversationIdFromTranscriptPath,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName
} from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import type { StructuredAgentSessionGoneRun } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { isAntigravityAgyOrcaAccountHome } from './antigravity-agy-orca-home'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'

const AGY_CLI_HOME = 'antigravity-cli'
const FULL_TRANSCRIPT = 'transcript_full.jsonl'
const COMPACT_TRANSCRIPT = 'transcript.jsonl'
const MAX_TRANSCRIPT_CHUNKS = 256
const CHUNK_DIR_READ_BUFFER_SIZE = 64

export type AntigravityTranscriptSource = {
  files: readonly string[]
  chunkDir?: string
  isFullTranscript: boolean
  selection: ReadonlyMap<string, string | null>
  skippedChunkDirs?: ReadonlyMap<string, 'empty' | 'too-large'>
  stamp: string
  cacheKey: string
}

export type FindAntigravityTranscriptResult =
  | { kind: 'found'; source: AntigravityTranscriptSource }
  | { kind: 'missing' }
  | { kind: 'changed' }
  | { kind: 'too-large'; cacheKey: string }

async function statWithSignal(filePath: string, signal: AbortSignal) {
  signal.throwIfAborted()
  return waitForPromiseWithSignal(
    stat(filePath, { bigint: true }).catch((error: unknown) => {
      if (isMissingTranscriptPathError(error)) {
        return null
      }
      throw error
    }),
    signal
  )
}

const closeDirectoryQuietly = (dir: DirectoryHandle) => dir.close().catch(() => {})

async function listChunkNames(
  chunkDir: string,
  signal: AbortSignal
): Promise<string[] | 'too-large' | null> {
  signal.throwIfAborted()
  const openPromise = openDirectory(chunkDir, { bufferSize: CHUNK_DIR_READ_BUFFER_SIZE })
  let dir: DirectoryHandle
  try {
    dir = await waitForPromiseWithSignal(openPromise, signal)
  } catch (error) {
    void openPromise.then(closeDirectoryQuietly, () => {})
    throw error
  }
  const names: string[] = []
  let readSettled = true
  let pendingRead: Promise<unknown> | null = null
  const markSettled = () => {
    readSettled = true
  }
  try {
    for (;;) {
      signal.throwIfAborted()
      readSettled = false
      const readPromise = dir.read()
      pendingRead = readPromise
      void readPromise.then(markSettled, markSettled)
      const entry = await waitForPromiseWithSignal(readPromise, signal)
      pendingRead = null
      if (!entry) {
        break
      }
      if (entry.isFile() && isAntigravityChunkFileName(entry.name)) {
        names.push(entry.name)
        if (names.length > MAX_TRANSCRIPT_CHUNKS) {
          return 'too-large'
        }
      }
    }
  } finally {
    const close = () => closeDirectoryQuietly(dir)
    if (pendingRead && !readSettled) {
      // Wait for an in-flight read before closing so Node does not reject with ERR_DIR_CONCURRENT_OPERATION.
      void pendingRead.then(close, close)
    } else {
      await waitForPromiseWithSignal(close(), signal)
    }
  }
  return names.length === 0 ? null : names.sort(compareAntigravityChunkFileNames)
}

async function listChunkNamesOrChanged(
  chunkDir: string,
  signal: AbortSignal
): Promise<string[] | 'too-large' | 'changed' | null> {
  return listChunkNames(chunkDir, signal).catch((error: unknown) => {
    if (isMissingTranscriptPathError(error)) {
      return 'changed' as const
    }
    throw error
  })
}

export function formatAntigravityFileStamp(
  info: Pick<BigIntStats, 'size' | 'mtimeNs' | 'ctimeNs' | 'ino'>
): string {
  return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`
}

async function computeFilesStamp(
  files: readonly string[],
  signal: AbortSignal
): Promise<string | null> {
  const parts: string[] = []
  for (const filePath of files) {
    const info = await statWithSignal(filePath, signal)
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
  for (const [path, stamp] of source.selection) {
    const info = await statWithSignal(path, signal)
    if ((info ? formatAntigravityFileStamp(info) : null) !== stamp) {
      return null
    }
  }
  // NTFS directory stats keep size=0 and coarse mtime ticks, so check chunk membership via directory listing.
  if (source.skippedChunkDirs) {
    for (const [dir, expected] of source.skippedChunkDirs) {
      const names = await listChunkNamesOrChanged(dir, signal)
      if (expected === 'empty' ? names !== null : names !== 'too-large') {
        return null
      }
    }
  }
  if (source.chunkDir) {
    const names = await listChunkNamesOrChanged(source.chunkDir, signal)
    if (!Array.isArray(names) || names.length !== source.files.length) {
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
  selection: Map<string, string | null>,
  skippedChunkDirs: Map<string, 'empty' | 'too-large'>,
  signal: AbortSignal
): Promise<FindAntigravityTranscriptResult | null> {
  const monoName = isFullTranscript ? FULL_TRANSCRIPT : COMPACT_TRANSCRIPT
  const filePath = join(logs, monoName)
  if (antigravityConversationIdFromTranscriptPath(filePath) === providerSessionId) {
    const info = await statWithSignal(filePath, signal)
    if (info?.isFile()) {
      return {
        kind: 'found',
        source: {
          files: [filePath],
          isFullTranscript,
          selection,
          ...(skippedChunkDirs.size > 0 ? { skippedChunkDirs } : {}),
          stamp: formatAntigravityFileStamp(info),
          cacheKey: filePath
        }
      }
    }
    selection.set(filePath, info ? formatAntigravityFileStamp(info) : null)
  }
  const chunkDir = join(logs, 'chunks', isFullTranscript ? 'transcript_full' : 'transcript')
  const dir = await statWithSignal(chunkDir, signal)
  if (!dir?.isDirectory()) {
    selection.set(chunkDir, dir ? formatAntigravityFileStamp(dir) : null)
    return null
  }
  const names = await listChunkNamesOrChanged(chunkDir, signal)
  if (names === 'changed') {
    return { kind: 'changed' }
  }
  if (names === 'too-large') {
    skippedChunkDirs.set(chunkDir, 'too-large')
    return { kind: 'too-large', cacheKey: chunkDir }
  }
  if (!names) {
    skippedChunkDirs.set(chunkDir, 'empty')
    return null
  }
  const files = names.map((name) => join(chunkDir, name))
  if (
    files.some((file) => antigravityConversationIdFromTranscriptPath(file) !== providerSessionId)
  ) {
    skippedChunkDirs.set(chunkDir, 'empty')
    return null
  }
  const stamp = await computeFilesStamp(files, signal)
  if (stamp === null) {
    return { kind: 'changed' }
  }
  return {
    kind: 'found',
    source: {
      files,
      chunkDir,
      isFullTranscript,
      selection,
      ...(skippedChunkDirs.size > 0 ? { skippedChunkDirs } : {}),
      stamp,
      cacheKey: `${chunkDir}#${names.length}`
    }
  }
}

export async function findAntigravityTranscriptSource(
  record: StructuredAgentSessionGoneRun['record'],
  providerSessionId: string,
  signal: AbortSignal
): Promise<FindAntigravityTranscriptResult> {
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
  const selection = new Map<string, string | null>()
  const skippedChunkDirs = new Map<string, 'empty' | 'too-large'>()
  for (const isFullTranscript of [true, false]) {
    let oversized: Extract<FindAntigravityTranscriptResult, { kind: 'too-large' }> | null = null
    for (const logs of logDirs) {
      const result = await probeLogsDir(
        logs,
        providerSessionId,
        isFullTranscript,
        selection,
        skippedChunkDirs,
        signal
      )
      if (result?.kind === 'found' || result?.kind === 'changed') {
        return result
      }
      if (result?.kind === 'too-large' && !oversized) {
        oversized = result
      }
    }
    if (oversized) {
      return oversized
    }
  }
  return { kind: 'missing' }
}
