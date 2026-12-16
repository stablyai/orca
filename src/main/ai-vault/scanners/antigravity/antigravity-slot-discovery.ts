import { join } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '../../../../shared/concurrency/map-with-concurrency'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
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
  type SlotDirFs
} from './antigravity-slot-layout-cache'
import { appendChunkedAntigravityTranscripts } from './antigravity-transcript-candidates'

const SLOT_DISCOVERY_CONCURRENCY = 8

function buildActiveJournalSlotNativeIds(
  prepared: PreparedOrcaJournalDiscovery | null
): Map<string, string | null> | null {
  if (!prepared || prepared.status !== 'ready' || prepared.rows.length === 0) {
    return null
  }
  const bySlot = new Map<string, string | null>()
  for (const row of prepared.rows) {
    if (row.agent !== 'antigravity' || !row.nativeId || row.cwd === null) {
      continue
    }
    const slotName = nativeChatScratchFolderName(row.sessionId)
    bySlot.set(slotName, bySlot.has(slotName) ? null : row.nativeId)
  }
  return bySlot.size > 0 ? bySlot : null
}

/**
 * Bounded-parallel, directory-mtime-cached discovery for isolated `<userData>/agy-sessions` slots.
 * Skips single-conversation slots already owned by the Orca journal and avoids walking intermediate
 * `<slot>/` and `.system_generated/` directories.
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

  const antigravityConversationIds = new Set<string>()
  const chunkOnlyLogsDirs: string[] = []
  const files = new SessionNewestFiles(limit)
  const scopeFiles: FileWithMtime[] | undefined = keepScopeFiles ? [] : undefined
  const pairedSiblings = new Map<string, FileWithMtime>()
  const source = { close: (): void => undefined }

  const dirFs: SlotDirFs = {
    lstatDirIdentity: async (dirPath) => {
      try {
        const stats = await gate(() => wslGatedLstat(dirPath, 'scan', signal))
        return !stats.isSymbolicLink() && stats.isDirectory()
          ? { dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs }
          : null
      } catch (error) {
        throwIfAiVaultScanCancelled(signal)
        if (error instanceof WslTranscriptFsError) {
          throw error
        }
        return null
      }
    },
    readDirSafe: async (dirPath) => {
      try {
        return await gate(() => wslGatedReaddir(dirPath, 'scan', signal))
      } catch (error) {
        throwIfAiVaultScanCancelled(signal)
        if (error instanceof WslTranscriptFsError) {
          throw error
        }
        return null
      }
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
      return { agent: 'antigravity', rootDir: slotsRoot, files: [], antigravityConversationIds }
    }
    source.close = openAiVaultScanSource(signal, 'antigravity')
    const slotNames = rootEntries
      .filter((entry) => entry.isDirectory() && isNativeChatScratchFolderName(entry.name))
      .map((entry) => entry.name)
    const activeSlotNativeIds = buildActiveJournalSlotNativeIds(preparedJournal)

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
        // Single-conversation slots matching an active Orca journal row are already served by journal.sqlite.
        if (
          brain.conversationIds.length === 1 &&
          activeSlotNativeIds?.get(slotName) === brain.conversationIds[0]
        ) {
          return
        }
        for (const convId of brain.conversationIds) {
          throwIfAiVaultScanCancelled(signal)
          antigravityConversationIds.add(convId)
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
          if (logs.hasChunksOnly) {
            chunkOnlyLogsDirs.push(logsDir)
            continue
          }
          const observedPair: FileWithMtime[] = []
          for (const fileName of logs.fileNames) {
            const observed = await observeTranscript(join(logsDir, fileName))
            if (observed) {
              observedPair.push(observed)
            }
          }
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
          if (observedPair.length > 0) {
            noteAiVaultScanWorkChanged(signal)
          }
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
    return { agent: 'antigravity', rootDir: slotsRoot, files: [], antigravityConversationIds }
  } finally {
    source.close()
  }

  let discovery: SessionFileDiscovery = {
    agent: 'antigravity',
    rootDir: slotsRoot,
    files: files.newest(),
    scopeFiles
  }
  if (chunkOnlyLogsDirs.length > 0) {
    discovery = await appendChunkedAntigravityTranscripts(
      discovery,
      chunkOnlyLogsDirs,
      limit,
      keepScopeFiles,
      issues,
      signal,
      statCache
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
  return { ...discovery, antigravityConversationIds }
}
