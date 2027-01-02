import { join } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { errorMessage } from '#shared/errors/error-message'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchFolderName
} from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import {
  wslGatedLstat,
  wslGatedReaddir,
  wslGatedStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type { SessionDiscoveryStatCache } from '../../discovery/session-discovery-stat-cache'
import { observeSessionFile } from '../../discovery/session-file-observation'
import { SessionNewestFiles } from '../../discovery/session-newest-files'
import { withNativeDiscoverySlot } from '../../discovery/session-scanner-discovery'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  noteAiVaultScanFileFound,
  noteAiVaultScanWorkChanged,
  openAiVaultScanSource
} from '../../scan-lifecycle/ai-vault-scan-progress'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../session-scanner-types'
import type { PreparedOrcaJournalDiscovery } from '../orca-journal/session-scanner-orca-journal-sources'
import {
  pruneCachedSlotsForRoot,
  resolveCachedConversationLogs,
  resolveCachedSlotBrain,
  resolveCachedSlotConversation,
  resolveDirentConversationLogs,
  type CachedSlotBrain,
  type SlotDirFs
} from './antigravity-slot-layout-cache'
import { appendChunkedAntigravityTranscripts } from './antigravity-transcript-candidates'
import { ANTIGRAVITY_FULL_TRANSCRIPT_FILE } from './session-scanner-antigravity-paths'

const SLOT_DISCOVERY_CONCURRENCY = 8

type BrainWalkContext = {
  dirFs: SlotDirFs
  files: SessionNewestFiles
  scopeFiles?: FileWithMtime[]
  pairedSiblings: Map<string, FileWithMtime>
  antigravityArtifactPaths: Map<string, string>
  observeTranscript: (
    filePath: string,
    dirVerifiedUnchanged: boolean
  ) => Promise<{ file: FileWithMtime; reused: boolean } | null>
  standaloneBrain: boolean
  statCache?: SessionDiscoveryStatCache
  signal?: AbortSignal
}

async function resolveConversationForWalk(
  ctx: BrainWalkContext,
  brain: CachedSlotBrain,
  brainDir: string,
  convId: string
): Promise<{
  convDir: string
  artifactFileName: string | null
  logs: {
    logsDir: string
    fileNames: readonly string[]
    hasChunksOnly: boolean
    logsMtimeMs: number | null
    reusedCache: boolean
  } | null
} | null> {
  if (ctx.standaloneBrain && brain.brainDev === 0) {
    const resolved = await resolveDirentConversationLogs(brainDir, convId, ctx.dirFs)
    if (!resolved) {
      return null
    }
    return {
      convDir: resolved.convDir,
      artifactFileName: resolved.artifactFileName,
      logs: resolved.logs ? { ...resolved.logs, logsMtimeMs: null, reusedCache: false } : null
    }
  }
  const resolvedConv = await resolveCachedSlotConversation(
    brain,
    brainDir,
    convId,
    ctx.dirFs,
    ctx.statCache
  )
  if (!resolvedConv) {
    return null
  }
  const { convDir, conversation } = resolvedConv
  if (!conversation.hasSystemDir) {
    return { convDir, artifactFileName: conversation.artifactFileName, logs: null }
  }
  const resolvedLogs = await resolveCachedConversationLogs(
    brain,
    brainDir,
    convId,
    ctx.dirFs,
    ctx.statCache
  )
  return {
    convDir,
    artifactFileName: conversation.artifactFileName,
    logs: resolvedLogs
      ? {
          logsDir: resolvedLogs.logsDir,
          fileNames: resolvedLogs.logs.fileNames,
          hasChunksOnly: resolvedLogs.logs.hasChunksOnly,
          logsMtimeMs: resolvedLogs.logsMtimeMs,
          reusedCache: resolvedLogs.reusedCache
        }
      : null
  }
}

async function observeConversationInBrain(
  ctx: BrainWalkContext,
  brain: CachedSlotBrain,
  brainDir: string,
  convId: string,
  onChunkOnlyLogsDir: (logsDir: string) => void,
  options?: { onObserved?: () => void; journalMtimeMs?: number }
): Promise<void> {
  throwIfAiVaultScanCancelled(ctx.signal)
  const resolved = await resolveConversationForWalk(ctx, brain, brainDir, convId)
  if (!resolved) {
    return
  }
  if (resolved.artifactFileName !== null) {
    ctx.antigravityArtifactPaths.set(
      resolved.convDir,
      join(resolved.convDir, resolved.artifactFileName)
    )
  }
  if (!resolved.logs) {
    return
  }
  const { logsDir, fileNames, hasChunksOnly, logsMtimeMs, reusedCache } = resolved.logs
  if (!hasChunksOnly && fileNames.length === 0) {
    return
  }
  if (hasChunksOnly) {
    onChunkOnlyLogsDir(logsDir)
    return
  }
  ctx.statCache?.observeDirectory(logsDir, logsMtimeMs)
  const allowReuse =
    reusedCache &&
    (options?.journalMtimeMs === undefined ||
      ctx.statCache === undefined ||
      ctx.statCache.isQuietTimestamp(options.journalMtimeMs))
  const observedPair: FileWithMtime[] = []
  for (const fileName of fileNames) {
    const observed = await ctx.observeTranscript(join(logsDir, fileName), allowReuse)
    if (observed) {
      observedPair.push(observed.file)
      // On verified reuse, a quiet committed full transcript outranks its compact sibling.
      if (
        fileName === ANTIGRAVITY_FULL_TRANSCRIPT_FILE &&
        observed.reused &&
        (observed.file.sizeBytes ?? 0) > 0
      ) {
        // Skipping the compact sibling ranks by full mtime (only >24h-quiet indexer reuse passes).
        break
      }
    }
  }
  if (observedPair.length === 0) {
    return
  }
  options?.onObserved?.()
  if (observedPair.length === 2) {
    ctx.pairedSiblings.set(observedPair[0]!.path, observedPair[1]!)
    ctx.pairedSiblings.set(observedPair[1]!.path, observedPair[0]!)
  }
  for (const file of observedPair) {
    if (Number.isNaN(file.mtimeMs) || ctx.files.wouldRetain(file.mtimeMs) || ctx.scopeFiles) {
      const overflowed = ctx.files.add(file)
      if (overflowed && ctx.scopeFiles) {
        ctx.scopeFiles.push(overflowed)
      }
    }
  }
  noteAiVaultScanWorkChanged(ctx.signal)
}

type ActiveJournalSlotMeta = {
  cwd: string | null | undefined
  mtimeMs: number
}

function mergeJournalSlotCwd(
  previous: string | null | undefined,
  next: string | null
): string | null | undefined {
  if (next === null) {
    return previous
  }
  return previous === undefined || previous === next ? next : null
}

function buildActiveJournalSlotMeta(
  prepared: PreparedOrcaJournalDiscovery | null
): Map<string, Map<string, ActiveJournalSlotMeta>> | null {
  if (!prepared || prepared.status !== 'ready' || prepared.rows.length === 0) {
    return null
  }
  const bySlot = new Map<string, Map<string, ActiveJournalSlotMeta>>()
  for (const row of prepared.rows) {
    if (row.agent !== 'antigravity' || !row.nativeId) {
      continue
    }
    const slotName = nativeChatScratchFolderName(row.sessionId)
    const byConv = bySlot.get(slotName) ?? new Map<string, ActiveJournalSlotMeta>()
    bySlot.set(slotName, byConv)
    const prev = byConv.get(row.nativeId)
    byConv.set(row.nativeId, {
      cwd: mergeJournalSlotCwd(prev?.cwd, row.cwd),
      mtimeMs: prev === undefined ? row.mtimeMs : Math.max(prev.mtimeMs, row.mtimeMs)
    })
  }
  return bySlot.size > 0 ? bySlot : null
}

/**
 * Bounded-parallel, directory-mtime-cached discovery for isolated `<userData>/agy-sessions` slots.
 * Emits native transcripts and top-level artifacts for active and cleared slots while skipping
 * intermediate `<slot>/` and `.system_generated/` listings and reusing journal cwds for active rows.
 */
export async function discoverAntigravitySessionSlotRoot(args: {
  slotsRoot: string
  limit: number
  keepScopeFiles: boolean
  issues: AiVaultScanIssue[]
  options: AiVaultScanOptions
  preparedJournal?: Promise<PreparedOrcaJournalDiscovery | null>
  standaloneBrain?: boolean
}): Promise<SessionFileDiscovery> {
  const { slotsRoot, limit, keepScopeFiles, issues, options } = args
  const signal = options.signal
  const statCache = options.statCache
  const native = !isWslUncPath(slotsRoot)
  const gate = <T>(read: () => Promise<T>): Promise<T> =>
    native ? withNativeDiscoverySlot(read) : read()

  const antigravityArtifactPaths = new Map<string, string>()
  const antigravityConversationIds = new Set<string>()
  const antigravitySlotJournalCwds = new Map<string, Map<string, string>>()
  const chunkOnlyMeta = new Map<
    string,
    { slotDir: string; convId: string; journalCwd?: string | null }
  >()
  const files = new SessionNewestFiles(limit)
  const scopeFiles: FileWithMtime[] | undefined = keepScopeFiles ? [] : undefined
  const pairedSiblings = new Map<string, FileWithMtime>()
  const source = { close: (): void => undefined }

  const emptyDiscovery = (): SessionFileDiscovery => ({
    agent: 'antigravity',
    rootDir: slotsRoot,
    files: [],
    antigravityArtifactPaths: new Map(),
    antigravityConversationIds: new Set()
  })

  const recordObservedConversation = (
    slotDir: string,
    convId: string,
    journalCwd?: string | null
  ): void => {
    antigravityConversationIds.add(convId)
    if (!journalCwd) {
      return
    }
    const historyPath = join(slotDir, 'history.jsonl')
    const byConv = antigravitySlotJournalCwds.get(historyPath) ?? new Map<string, string>()
    antigravitySlotJournalCwds.set(historyPath, byConv)
    byConv.set(convId, journalCwd)
  }

  const safeFs = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await gate(read)
    } catch (error) {
      throwIfAiVaultScanCancelled(signal)
      if (error instanceof WslTranscriptFsError) {
        throw error
      }
      return null
    }
  }

  const dirFs: SlotDirFs = {
    lstatDirIdentity: async (dirPath) => {
      const stats = await safeFs(() => wslGatedLstat(dirPath, 'scan', signal))
      return stats && !stats.isSymbolicLink() && stats.isDirectory()
        ? { dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs }
        : null
    },
    statDirIdentity: async (dirPath) => {
      const stats = await safeFs(() => wslGatedStat(dirPath, 'scan', signal))
      return stats && stats.isDirectory()
        ? { dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs }
        : null
    },
    readDirSafe: (dirPath) => safeFs(() => wslGatedReaddir(dirPath, 'scan', signal))
  }

  const observeTranscript = async (
    filePath: string,
    dirVerifiedUnchanged: boolean
  ): Promise<{ file: FileWithMtime; reused: boolean } | null> => {
    const cached = dirVerifiedUnchanged ? statCache?.reusable(filePath, true) : undefined
    // Committed zero-byte transcripts always stat fresh so in-place appends are observed.
    const reused = cached && (cached.file.sizeBytes ?? 0) > 0 ? cached : undefined
    const observation =
      reused ?? (await gate(() => observeSessionFile(filePath, undefined, signal)))
    throwIfAiVaultScanCancelled(signal)
    if (!reused) {
      statCache?.observed(filePath, 'file' in observation ? observation : null)
    }
    if ('issue' in observation) {
      recordSessionScanIssue(issues, { agent: 'antigravity', ...observation.issue })
      return null
    }
    noteAiVaultScanFileFound(signal, 'antigravity', observation.file)
    try {
      return {
        file: { ...observation.file, modifiedAt: new Date(observation.file.mtimeMs).toISOString() },
        reused: reused !== undefined
      }
    } catch (err) {
      recordSessionScanIssue(issues, {
        agent: 'antigravity',
        path: observation.file.path,
        message: errorMessage(err)
      })
      return null
    }
  }

  const ctx: BrainWalkContext = {
    dirFs,
    files,
    scopeFiles,
    pairedSiblings,
    antigravityArtifactPaths,
    observeTranscript,
    standaloneBrain: args.standaloneBrain === true,
    statCache,
    signal
  }

  try {
    throwIfAiVaultScanCancelled(signal)
    if (args.standaloneBrain) {
      const brain = await resolveCachedSlotBrain(slotsRoot, slotsRoot, dirFs, statCache, true)
      throwIfAiVaultScanCancelled(signal)
      if (!brain) {
        return emptyDiscovery()
      }
      source.close = openAiVaultScanSource(signal, 'antigravity')
      for (const convId of brain.conversationIds) {
        antigravityConversationIds.add(convId)
      }
      await mapWithConcurrencyUntilFailure(
        brain.conversationIds,
        SLOT_DISCOVERY_CONCURRENCY,
        (convId) =>
          observeConversationInBrain(ctx, brain, slotsRoot, convId, (logsDir) => {
            chunkOnlyMeta.set(logsDir, { slotDir: slotsRoot, convId })
          })
      )
    } else {
      const [rootEntries, preparedJournal] = await Promise.all([
        dirFs.readDirSafe(slotsRoot),
        args.preparedJournal ? args.preparedJournal.catch(() => null) : Promise.resolve(null)
      ])
      throwIfAiVaultScanCancelled(signal)
      if (!rootEntries) {
        return emptyDiscovery()
      }
      source.close = openAiVaultScanSource(signal, 'antigravity')
      const slotNames = rootEntries
        .filter((entry) => entry.isDirectory() && isNativeChatScratchFolderName(entry.name))
        .map((entry) => entry.name)
      pruneCachedSlotsForRoot(slotsRoot, new Set(slotNames))
      const activeSlotMeta = native ? buildActiveJournalSlotMeta(preparedJournal) : null

      await mapWithConcurrencyUntilFailure(
        slotNames,
        SLOT_DISCOVERY_CONCURRENCY,
        async (slotName) => {
          throwIfAiVaultScanCancelled(signal)
          const slotDir = join(slotsRoot, slotName)
          const brainDir = join(slotDir, 'brain')
          const brain = await resolveCachedSlotBrain(slotDir, brainDir, dirFs, statCache)
          if (!brain || brain.conversationIds.length === 0) {
            return
          }
          const slotMeta = activeSlotMeta?.get(slotName)
          for (const convId of brain.conversationIds) {
            const convMeta = slotMeta?.get(convId)
            const journalCwd = convMeta?.cwd ?? null
            await observeConversationInBrain(
              ctx,
              brain,
              brainDir,
              convId,
              (logsDir) => chunkOnlyMeta.set(logsDir, { slotDir, convId, journalCwd }),
              {
                onObserved: () => recordObservedConversation(slotDir, convId, journalCwd),
                journalMtimeMs: convMeta?.mtimeMs
              }
            )
          }
        }
      )
    }
  } catch (err) {
    throwIfAiVaultScanCancelled(signal)
    if (!(err instanceof WslTranscriptFsError)) {
      throw err
    }
    recordSessionScanIssue(issues, {
      agent: 'antigravity',
      path: slotsRoot,
      ...scanIssueTextFromError(err)
    })
    return emptyDiscovery()
  } finally {
    source.close()
  }

  let discovery: SessionFileDiscovery = {
    agent: 'antigravity',
    rootDir: slotsRoot,
    files: files.newest(),
    scopeFiles
  }
  if (chunkOnlyMeta.size > 0) {
    discovery = await appendChunkedAntigravityTranscripts(
      discovery,
      [...chunkOnlyMeta.keys()],
      limit,
      keepScopeFiles,
      issues,
      signal,
      statCache,
      (logsDir) => {
        const meta = chunkOnlyMeta.get(logsDir)
        if (meta) {
          recordObservedConversation(meta.slotDir, meta.convId, meta.journalCwd)
        }
      }
    )
  }
  // Restore any full/compact sibling dropped by the recency cap without extra lstat calls.
  if (pairedSiblings.size > 0 && discovery.files.length > 0) {
    const byPath = new Map(discovery.files.map((file) => [file.path, file]))
    for (const file of discovery.files) {
      const sibling = pairedSiblings.get(file.path)
      if (sibling && !byPath.has(sibling.path)) {
        byPath.set(sibling.path, sibling)
      }
    }
    if (byPath.size !== discovery.files.length) {
      discovery = { ...discovery, files: [...byPath.values()] }
    }
  }
  return {
    ...discovery,
    antigravityArtifactPaths,
    antigravityConversationIds,
    ...(antigravitySlotJournalCwds.size > 0 ? { antigravitySlotJournalCwds } : {})
  }
}
