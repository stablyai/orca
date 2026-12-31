import { join } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchFolderName
} from '../../../native-chat/conversation-files/native-chat-scratch-folder'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { SessionNewestFiles } from '../../discovery/session-newest-files'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { openAiVaultScanSource } from '../../scan-lifecycle/ai-vault-scan-progress'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileDiscovery
} from '../../session-scanner-types'
import type { PreparedOrcaJournalDiscovery } from '../orca-journal/session-scanner-orca-journal-sources'
import {
  ANTIGRAVITY_DISCOVERY_BATCH_SIZE,
  ANTIGRAVITY_DISCOVERY_CONCURRENCY,
  createAntigravityDirFs,
  createAntigravityDiscoveryGate,
  createAntigravityTranscriptObserver,
  emptyAntigravityDiscovery,
  inspectCachedAntigravityConversation,
  recordObservedTranscriptPair,
  restoreDroppedTranscriptSiblings,
  type CachedAntigravityConversationScan
} from './antigravity-brain-discovery'
import { resolveCachedSlotBrain } from './antigravity-slot-layout-cache'
import { appendChunkedAntigravityTranscripts } from './antigravity-transcript-candidates'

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
  const gate = createAntigravityDiscoveryGate(slotsRoot)
  const dirFs = createAntigravityDirFs(gate, signal, false)
  const observeLogsTranscripts = createAntigravityTranscriptObserver({
    gate,
    statCache,
    issues,
    signal
  })

  const antigravityArtifactPaths = new Map<string, string>()
  const antigravityConversationIds = new Set<string>()
  const antigravitySlotJournalCwds = new Map<string, Map<string, string>>()
  const chunkOnlyMeta = new Map<
    string,
    { slotDir: string; convId: string; journalCwd?: string | null }
  >()
  const files = new SessionNewestFiles(limit)
  const scopeFiles: FileWithMtime[] | undefined = keepScopeFiles ? [] : undefined
  const pairedSiblings = Number.isFinite(limit) ? new Map<string, FileWithMtime>() : undefined
  const source = { close: (): void => undefined }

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

  try {
    throwIfAiVaultScanCancelled(signal)
    const [rootEntries, preparedJournal] = await Promise.all([
      dirFs.readDirSafe(slotsRoot),
      args.preparedJournal ? args.preparedJournal.catch(() => null) : Promise.resolve(null)
    ])
    throwIfAiVaultScanCancelled(signal)
    if (!rootEntries) {
      return emptyAntigravityDiscovery(slotsRoot)
    }
    source.close = openAiVaultScanSource(signal, 'antigravity')
    const slotNames = rootEntries
      .filter((entry) => entry.isDirectory() && isNativeChatScratchFolderName(entry.name))
      .map((entry) => entry.name)
    const activeSlotCwds = native ? buildActiveJournalSlotCwds(preparedJournal) : null

    for (let offset = 0; offset < slotNames.length; offset += ANTIGRAVITY_DISCOVERY_BATCH_SIZE) {
      const batch = slotNames.slice(offset, offset + ANTIGRAVITY_DISCOVERY_BATCH_SIZE)
      const slotScans = await mapWithConcurrencyUntilFailure(
        batch,
        ANTIGRAVITY_DISCOVERY_CONCURRENCY,
        async (slotName) => {
          throwIfAiVaultScanCancelled(signal)
          const slotDir = join(slotsRoot, slotName)
          const brainDir = join(slotDir, 'brain')
          const brain = await resolveCachedSlotBrain(slotDir, brainDir, dirFs, statCache)
          if (!brain || brain.conversationIds.length === 0) {
            return null
          }
          const slotCwds = activeSlotCwds?.get(slotName)
          const conversations: {
            scan: CachedAntigravityConversationScan
            journalCwd?: string | null
          }[] = []
          for (const convId of brain.conversationIds) {
            const scan = await inspectCachedAntigravityConversation({
              brain,
              brainDir,
              convId,
              dirFs,
              statCache,
              signal,
              observeLogsTranscripts
            })
            if (scan) {
              conversations.push({ scan, journalCwd: slotCwds?.get(convId) })
            }
          }
          return { slotDir, conversations }
        }
      )

      for (const slot of slotScans) {
        if (!slot) {
          continue
        }
        for (const { scan, journalCwd } of slot.conversations) {
          if (scan.artifact) {
            antigravityArtifactPaths.set(scan.artifact.convDir, scan.artifact.artifactPath)
          }
          if (scan.chunkOnlyLogsDir) {
            chunkOnlyMeta.set(scan.chunkOnlyLogsDir, {
              slotDir: slot.slotDir,
              convId: scan.convId,
              journalCwd
            })
          } else if (scan.observedPair) {
            recordObservedConversation(slot.slotDir, scan.convId, journalCwd)
            recordObservedTranscriptPair(scan.observedPair, files, scopeFiles, pairedSiblings)
          }
        }
      }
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
    return emptyAntigravityDiscovery(slotsRoot)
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
  discovery = restoreDroppedTranscriptSiblings(discovery, pairedSiblings)
  return {
    ...discovery,
    antigravityArtifactPaths,
    antigravityConversationIds,
    ...(antigravitySlotJournalCwds.size > 0 ? { antigravitySlotJournalCwds } : {})
  }
}
