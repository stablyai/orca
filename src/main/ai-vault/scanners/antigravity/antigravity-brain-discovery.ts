import { join } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import { errorMessage } from '#shared/errors/error-message'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  wslGatedLstat,
  wslGatedReaddir,
  wslGatedStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import type {
  SessionDiscoveredFile,
  SessionDiscoveryStatCache
} from '../../discovery/session-discovery-stat-cache'
import type { SessionFileObservation } from '../../discovery/session-file-observation'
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
import {
  resolveCachedConversationLogs,
  resolveCachedSlotBrain,
  resolveCachedSlotConversation,
  type CachedSlotBrain,
  type SlotDirFs
} from './antigravity-slot-layout-cache'
import { appendChunkedAntigravityTranscripts } from './antigravity-transcript-candidates'

export const ANTIGRAVITY_DISCOVERY_CONCURRENCY = 8
export const ANTIGRAVITY_DISCOVERY_BATCH_SIZE = 64

export type CachedAntigravityConversationScan = {
  convId: string
  artifact?: { convDir: string; artifactPath: string }
  chunkOnlyLogsDir?: string
  observedPair?: readonly FileWithMtime[]
}

export function createAntigravityDiscoveryGate(
  rootDir: string
): <T>(read: () => Promise<T>) => Promise<T> {
  const native = !isWslUncPath(rootDir)
  return <T>(read: () => Promise<T>): Promise<T> =>
    native ? withNativeDiscoverySlot(read) : read()
}

export function createAntigravityDirFs(
  gate: <T>(read: () => Promise<T>) => Promise<T>,
  signal: AbortSignal | undefined,
  followRootSymlink: boolean
): SlotDirFs {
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
  return {
    ...(followRootSymlink
      ? {
          statDirIdentity: async (dirPath) => {
            const stats = await safeFs(() => wslGatedStat(dirPath, 'scan', signal))
            return stats && stats.isDirectory()
              ? { dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs }
              : null
          }
        }
      : {}),
    lstatDirIdentity: async (dirPath) => {
      const stats = await safeFs(() => wslGatedLstat(dirPath, 'scan', signal))
      return stats && !stats.isSymbolicLink() && stats.isDirectory()
        ? { dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs }
        : null
    },
    readDirSafe: (dirPath) => safeFs(() => wslGatedReaddir(dirPath, 'scan', signal))
  }
}

function toAntigravityFileWithMtime(
  file: SessionDiscoveredFile['file'],
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): FileWithMtime | null {
  noteAiVaultScanFileFound(signal, 'antigravity', file)
  try {
    return { ...file, modifiedAt: new Date(file.mtimeMs).toISOString() }
  } catch (err) {
    recordSessionScanIssue(issues, {
      agent: 'antigravity',
      path: file.path,
      message: errorMessage(err)
    })
    return null
  }
}

async function observeRegularAntigravityTranscript(
  filePath: string,
  signal?: AbortSignal
): Promise<SessionFileObservation | null> {
  try {
    // Use lstat rather than stat so a cached filename replaced by a symlink (even with restored logs mtime)
    // cannot escape the brain/slot root.
    const fileStat = await wslGatedLstat(filePath, 'scan', signal)
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      return null
    }
    return {
      file: {
        path: filePath,
        mtimeMs: fileStat.mtimeMs,
        sizeBytes: fileStat.size,
        sidecar: 'none',
        dev: fileStat.dev,
        ino: fileStat.ino,
        nlink: fileStat.nlink
      }
    }
  } catch (err) {
    throwIfAiVaultScanCancelled(signal)
    return { issue: { path: filePath, ...scanIssueTextFromError(err) } }
  }
}

export function createAntigravityTranscriptObserver(args: {
  gate: <T>(read: () => Promise<T>) => Promise<T>
  statCache?: SessionDiscoveryStatCache
  issues: AiVaultScanIssue[]
  signal?: AbortSignal
}): (logsDir: string, fileNames: readonly string[]) => Promise<FileWithMtime[]> {
  const { gate, statCache, issues, signal } = args
  const observeTranscript = async (filePath: string): Promise<FileWithMtime | null> => {
    const reused = statCache?.reusable(filePath)
    const observation =
      reused ?? (await gate(() => observeRegularAntigravityTranscript(filePath, signal)))
    throwIfAiVaultScanCancelled(signal)
    if (!reused) {
      statCache?.observed(
        filePath,
        observation !== null && 'file' in observation ? observation : null
      )
    }
    if (observation === null) {
      return null
    }
    if ('issue' in observation) {
      recordSessionScanIssue(issues, { agent: 'antigravity', ...observation.issue })
      return null
    }
    return toAntigravityFileWithMtime(observation.file, issues, signal)
  }

  return async (logsDir, fileNames) => {
    const observedPair: FileWithMtime[] = []
    for (const fileName of fileNames) {
      const observed = await observeTranscript(join(logsDir, fileName))
      if (observed) {
        observedPair.push(observed)
      }
    }
    return observedPair
  }
}

export function recordObservedTranscriptPair(
  observedPair: readonly FileWithMtime[],
  files: SessionNewestFiles,
  scopeFiles: FileWithMtime[] | undefined,
  pairedSiblings: Map<string, FileWithMtime> | undefined
): void {
  const retained = new Set<string>()
  for (const file of observedPair) {
    if (Number.isNaN(file.mtimeMs) || files.wouldRetain(file.mtimeMs) || scopeFiles) {
      const overflowed = files.add(file)
      if (overflowed === file) {
        scopeFiles?.push(file)
      } else {
        retained.add(file.path)
        if (overflowed) {
          retained.delete(overflowed.path)
          pairedSiblings?.delete(overflowed.path)
          scopeFiles?.push(overflowed)
        }
      }
    }
  }
  if (pairedSiblings && observedPair.length === 2 && retained.size > 0) {
    const [first, second] = observedPair
    if (retained.has(first!.path)) {
      pairedSiblings.set(first!.path, second!)
    }
    if (retained.has(second!.path)) {
      pairedSiblings.set(second!.path, first!)
    }
  }
}

/** Restore any full/compact sibling dropped by the recency cap without extra lstat calls. */
export function restoreDroppedTranscriptSiblings(
  discovery: SessionFileDiscovery,
  pairedSiblings: ReadonlyMap<string, FileWithMtime> | undefined
): SessionFileDiscovery {
  if (!pairedSiblings || pairedSiblings.size === 0 || discovery.files.length === 0) {
    return discovery
  }
  const byPath = new Map(discovery.files.map((file) => [file.path, file]))
  for (const file of discovery.files) {
    const sibling = pairedSiblings.get(file.path)
    if (sibling && !byPath.has(sibling.path)) {
      byPath.set(sibling.path, sibling)
    }
  }
  return byPath.size === discovery.files.length
    ? discovery
    : { ...discovery, files: [...byPath.values()] }
}

export function emptyAntigravityDiscovery(rootDir: string): SessionFileDiscovery {
  return {
    agent: 'antigravity',
    rootDir,
    files: [],
    antigravityArtifactPaths: new Map(),
    antigravityConversationIds: new Set()
  }
}

export async function inspectCachedAntigravityConversation(args: {
  brain: CachedSlotBrain
  brainDir: string
  convId: string
  dirFs: SlotDirFs
  statCache?: SessionDiscoveryStatCache
  signal?: AbortSignal
  observeLogsTranscripts: (
    logsDir: string,
    fileNames: readonly string[]
  ) => Promise<FileWithMtime[]>
}): Promise<CachedAntigravityConversationScan | null> {
  const { brain, brainDir, convId, dirFs, statCache, signal } = args
  throwIfAiVaultScanCancelled(signal)
  const resolvedConv = await resolveCachedSlotConversation(
    brain,
    brainDir,
    convId,
    dirFs,
    statCache
  )
  if (!resolvedConv) {
    return null
  }
  const artifact =
    resolvedConv.conversation.artifactFileName !== null
      ? {
          convDir: resolvedConv.convDir,
          artifactPath: join(resolvedConv.convDir, resolvedConv.conversation.artifactFileName)
        }
      : undefined
  if (!resolvedConv.conversation.hasSystemDir) {
    return artifact ? { convId, artifact } : null
  }
  const resolvedLogs = await resolveCachedConversationLogs(
    brain,
    brainDir,
    convId,
    dirFs,
    statCache
  )
  if (!resolvedLogs) {
    return artifact ? { convId, artifact } : null
  }
  const { logsDir, logs } = resolvedLogs
  if (!logs.hasChunksOnly && logs.fileNames.length === 0) {
    return artifact ? { convId, artifact } : null
  }
  if (logs.hasChunksOnly) {
    return { convId, ...(artifact ? { artifact } : {}), chunkOnlyLogsDir: logsDir }
  }
  const observedPair = await args.observeLogsTranscripts(logsDir, logs.fileNames)
  if (observedPair.length === 0) {
    return artifact ? { convId, artifact } : null
  }
  noteAiVaultScanWorkChanged(signal)
  return { convId, ...(artifact ? { artifact } : {}), observedPair }
}

/**
 * Bounded-parallel, directory-mtime-cached discovery for standard Antigravity `brain/` roots
 * (`~/.gemini/antigravity-cli/brain`, `~/.gemini/antigravity/brain`, and WSL roots).
 * Reuses the slot layout cache to skip intermediate `<convId>/` and `.system_generated/` listings,
 * and applies results in listing order so recency-cap tie-breaking stays deterministic.
 */
export async function discoverAntigravityBrainRoot(args: {
  rootDir: string
  limit: number
  keepScopeFiles: boolean
  issues: AiVaultScanIssue[]
  options: AiVaultScanOptions
}): Promise<SessionFileDiscovery> {
  const { rootDir, limit, keepScopeFiles, issues, options } = args
  const signal = options.signal
  const statCache = options.statCache
  const gate = createAntigravityDiscoveryGate(rootDir)
  const dirFs = createAntigravityDirFs(gate, signal, true)
  const observeLogsTranscripts = createAntigravityTranscriptObserver({
    gate,
    statCache,
    issues,
    signal
  })

  const antigravityArtifactPaths = new Map<string, string>()
  const antigravityConversationIds = new Set<string>()
  const chunkOnlyLogsDirs: string[] = []
  const files = new SessionNewestFiles(limit)
  const scopeFiles: FileWithMtime[] | undefined = keepScopeFiles ? [] : undefined
  const pairedSiblings = Number.isFinite(limit) ? new Map<string, FileWithMtime>() : undefined
  const source = { close: (): void => undefined }

  try {
    throwIfAiVaultScanCancelled(signal)
    const brain = await resolveCachedSlotBrain(rootDir, rootDir, dirFs, statCache)
    throwIfAiVaultScanCancelled(signal)
    if (!brain) {
      return emptyAntigravityDiscovery(rootDir)
    }
    source.close = openAiVaultScanSource(signal, 'antigravity')
    for (const convId of brain.conversationIds) {
      antigravityConversationIds.add(convId)
    }

    for (
      let offset = 0;
      offset < brain.conversationIds.length;
      offset += ANTIGRAVITY_DISCOVERY_BATCH_SIZE
    ) {
      const batch = brain.conversationIds.slice(offset, offset + ANTIGRAVITY_DISCOVERY_BATCH_SIZE)
      const scanned = await mapWithConcurrencyUntilFailure(
        batch,
        ANTIGRAVITY_DISCOVERY_CONCURRENCY,
        (convId) =>
          inspectCachedAntigravityConversation({
            brain,
            brainDir: rootDir,
            convId,
            dirFs,
            statCache,
            signal,
            observeLogsTranscripts
          })
      )
      for (const result of scanned) {
        if (!result) {
          continue
        }
        if (result.artifact) {
          antigravityArtifactPaths.set(result.artifact.convDir, result.artifact.artifactPath)
        }
        if (result.chunkOnlyLogsDir) {
          chunkOnlyLogsDirs.push(result.chunkOnlyLogsDir)
        } else if (result.observedPair) {
          recordObservedTranscriptPair(result.observedPair, files, scopeFiles, pairedSiblings)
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
      path: rootDir,
      ...scanIssueTextFromError(err)
    })
    return emptyAntigravityDiscovery(rootDir)
  } finally {
    source.close()
  }

  let discovery: SessionFileDiscovery = {
    agent: 'antigravity',
    rootDir,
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
  discovery = restoreDroppedTranscriptSiblings(discovery, pairedSiblings)
  return { ...discovery, antigravityArtifactPaths, antigravityConversationIds }
}
