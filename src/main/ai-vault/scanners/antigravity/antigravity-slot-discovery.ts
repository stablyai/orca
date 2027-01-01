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
  wslGatedReaddir
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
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
  resolveCachedConversationLogs,
  resolveCachedSlotBrain,
  resolveCachedSlotConversation,
  type SlotDirFs
} from './antigravity-slot-layout-cache'
import { appendChunkedAntigravityTranscripts } from './antigravity-transcript-candidates'

const SLOT_DISCOVERY_CONCURRENCY = 8

function buildActiveJournalSlotCwds(
  prepared: PreparedOrcaJournalDiscovery | null
): Map<string, Map<string, string | null>> | null {
  if (!prepared || prepared.status !== 'ready' || prepared.rows.length === 0) {
    return null
  }
  const bySlot = new Map<string, Map<string, string | null>>()
  for (const row of prepared.rows) {
    if (row.agent !== 'antigravity' || !row.nativeId || row.cwd === null) {
      continue
    }
    const slotName = nativeChatScratchFolderName(row.sessionId)
    const byConv = bySlot.get(slotName) ?? new Map<string, string | null>()
    bySlot.set(slotName, byConv)
    const prev = byConv.get(row.nativeId)
    byConv.set(row.nativeId, prev === undefined || prev === row.cwd ? row.cwd : null)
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
    readDirSafe: async (dirPath) => {
      const entries = await safeFs(() => wslGatedReaddir(dirPath, 'scan', signal))
      if (entries) {
        options.onDirectoryListed?.(dirPath, entries)
      }
      return entries
    }
  }

  const observeTranscript = async (filePath: string): Promise<FileWithMtime | null> => {
    const reused = statCache?.reusable(filePath)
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
      return { ...observation.file, modifiedAt: new Date(observation.file.mtimeMs).toISOString() }
    } catch (err) {
      recordSessionScanIssue(issues, {
        agent: 'antigravity',
        path: observation.file.path,
        message: errorMessage(err)
      })
      return null
    }
  }

  try {
    throwIfAiVaultScanCancelled(signal)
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
    const activeSlotCwds = native ? buildActiveJournalSlotCwds(preparedJournal) : null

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
        const slotCwds = activeSlotCwds?.get(slotName)
        for (const convId of brain.conversationIds) {
          throwIfAiVaultScanCancelled(signal)
          const resolvedConv = await resolveCachedSlotConversation(
            brain,
            brainDir,
            convId,
            dirFs,
            statCache
          )
          if (!resolvedConv) {
            continue
          }
          if (resolvedConv.conversation.artifactFileName !== null) {
            antigravityArtifactPaths.set(
              resolvedConv.convDir,
              join(resolvedConv.convDir, resolvedConv.conversation.artifactFileName)
            )
          }
          if (!resolvedConv.conversation.hasSystemDir) {
            continue
          }
          const resolvedLogs = await resolveCachedConversationLogs(
            brain,
            brainDir,
            convId,
            dirFs,
            statCache
          )
          if (!resolvedLogs) {
            continue
          }
          const { logsDir, logs } = resolvedLogs
          if (!logs.hasChunksOnly && logs.fileNames.length === 0) {
            continue
          }
          const journalCwd = slotCwds?.get(convId)
          if (logs.hasChunksOnly) {
            chunkOnlyMeta.set(logsDir, { slotDir, convId, journalCwd })
            continue
          }
          const observedPair: FileWithMtime[] = []
          for (const fileName of logs.fileNames) {
            const observed = await observeTranscript(join(logsDir, fileName))
            if (observed) {
              observedPair.push(observed)
            }
          }
          if (observedPair.length === 0) {
            continue
          }
          recordObservedConversation(slotDir, convId, journalCwd)
          if (observedPair.length === 2) {
            pairedSiblings.set(observedPair[0]!.path, observedPair[1]!)
            pairedSiblings.set(observedPair[1]!.path, observedPair[0]!)
          }
          for (const file of observedPair) {
            if (Number.isNaN(file.mtimeMs) || files.wouldRetain(file.mtimeMs) || scopeFiles) {
              const overflowed = files.add(file)
              if (overflowed && scopeFiles) {
                scopeFiles.push(overflowed)
              }
            }
          }
          noteAiVaultScanWorkChanged(signal)
        }
      }
    )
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
