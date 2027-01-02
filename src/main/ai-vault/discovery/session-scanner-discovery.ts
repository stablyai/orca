import type { Dirent } from 'node:fs'
import { extname, join } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { SessionNewestFiles } from './session-newest-files'
import type {
  AiVaultAgent,
  AiVaultScanIssue
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { wslGatedReaddir } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { recordSessionScanIssue, scanIssueTextFromError } from '../parsing/session-scan-issues'
import { aiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import type {
  FileWithMtime,
  SessionFileDiscovery,
  SessionFileWalkOptions,
  UnlimitedOverflowSink
} from '../session-scanner-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  noteAiVaultScanFileFound,
  noteAiVaultScanWorkChanged,
  openAiVaultScanSource
} from '../scan-lifecycle/ai-vault-scan-progress'
import { isAbsentForUserError, isMissingTranscriptPathError } from './session-path-absence'
import {
  DIR_ENTRY_DIR,
  DIR_ENTRY_FILE,
  type CachedDirectoryLayout,
  type SessionDiscoveryStatCache
} from './session-discovery-stat-cache'
import {
  directoryIdentity,
  directoryMtime,
  observeSessionFile,
  type SessionFileObservation
} from './session-file-observation'

const NATIVE_DISCOVERY_CONCURRENCY = 4
const NATIVE_DISCOVERY_BATCH_SIZE = 16
const MAX_DATE_TIMESTAMP_MS = 8.64e15
const nativeDiscoverySlots = new PrioritySemaphore(8)

type DirectoryWalkListing = readonly Dirent[] | CachedDirectoryLayout

function isCachedDirectoryLayout(listing: DirectoryWalkListing): listing is CachedDirectoryLayout {
  return !Array.isArray(listing)
}

export async function withNativeDiscoverySlot<T>(read: () => Promise<T>): Promise<T> {
  const release = await nativeDiscoverySlots.acquire(0)
  try {
    return await read()
  } finally {
    release()
  }
}

export async function discoverFiles(args: {
  rootDir: string
  limit: number
  agent: AiVaultAgent
  issues: AiVaultScanIssue[]
  extensions: string[]
  filePredicate?: (path: string, rootDir: string) => boolean
  selectFiles?: (files: readonly FileWithMtime[]) => FileWithMtime[]
  contentDependencyPath?: (path: string) => string | undefined | Promise<string | undefined>
  directoryPredicate?: (name: string, depth: number) => boolean
  excludeFile?: (file: Omit<FileWithMtime, 'modifiedAt'>, signal?: AbortSignal) => Promise<boolean>
  // Sees each listing the walk already made, so callers can read layout without another readdir.
  onDirectoryEntries?: (dirPath: string, entries: readonly Dirent[]) => void
  // A scoped scan walks every file this agent has, not only the newest `limit`.
  keepScopeFiles?: boolean
  // Unlimited scans stream files past `limit` here instead of keeping them.
  overflow?: UnlimitedOverflowSink
  statCache?: SessionDiscoveryStatCache
  signal?: AbortSignal
}): Promise<SessionFileDiscovery> {
  const { filePredicate, selectFiles } = args
  const files = new SessionNewestFiles(args.limit)
  const collectedForSelect: FileWithMtime[] | null = selectFiles ? [] : null
  const scopeFiles: FileWithMtime[] | undefined = args.keepScopeFiles ? [] : undefined
  let refusedSidecar = false
  let paths: string[] = []
  let pending: Promise<SessionFileObservation[]> | null = null
  const native = !isWslUncPath(args.rootDir)
  // Sidecars can change without their transcript, so agents with one always restat.
  const statCache = args.contentDependencyPath ? undefined : args.statCache
  const allowZeroDevice = args.agent !== 'codex'
  const canUseLayoutCache = Boolean(
    statCache && native && !args.onDirectoryEntries && !args.excludeFile
  )
  const source = { close: (): void => undefined }

  function consumeOne(observation: SessionFileObservation): void {
    if ('issue' in observation) {
      recordSessionScanIssue(args.issues, {
        agent: args.agent,
        ...observation.issue
      })
      return
    }
    noteAiVaultScanFileFound(args.signal, args.agent, observation.file)
    if (observation.file.sidecar === 'unknown' && !refusedSidecar) {
      refusedSidecar = true
      recordSessionScanIssue(args.issues, {
        agent: args.agent,
        path: observation.sidecarPath ?? args.rootDir,
        ...aiVaultScanIssueText('sessionMetadataUnreadable')
      })
    }
    const { mtimeMs } = observation.file
    if (
      !collectedForSelect &&
      !scopeFiles &&
      !args.overflow &&
      Math.abs(mtimeMs) <= MAX_DATE_TIMESTAMP_MS &&
      !files.wouldRetain(mtimeMs)
    ) {
      return
    }
    try {
      const modifiedAt = new Date(mtimeMs).toISOString()
      if (collectedForSelect) {
        collectedForSelect.push({ ...observation.file, modifiedAt })
      } else {
        keepOverflow(files.add({ ...observation.file, modifiedAt }))
      }
    } catch (err) {
      recordSessionScanIssue(args.issues, {
        agent: args.agent,
        path: observation.file.path,
        message: errorMessage(err)
      })
    }
  }

  function consume(observations: readonly SessionFileObservation[]): void {
    // A stat the cancel cut short is not an unreadable file; never record it.
    throwIfAiVaultScanCancelled(args.signal)
    for (const observation of observations) {
      consumeOne(observation)
    }
    noteAiVaultScanWorkChanged(args.signal)
  }

  function keepOverflow(left: FileWithMtime | null): void {
    if (left && args.overflow) {
      args.overflow.add(left)
    } else if (left) {
      scopeFiles?.push(left)
    }
  }

  async function finishPending(): Promise<void> {
    if (pending) {
      consume(await pending)
      pending = null
      await args.overflow?.settle()
    }
  }

  async function flushNativePending(): Promise<void> {
    await finishPending()
    if (paths.length) {
      const batch = paths
      paths = []
      consume(await readBatch(batch))
      await args.overflow?.settle()
    }
  }

  function queueNativeFile(path: string): void | Promise<void> {
    if (!args.excludeFile) {
      const reused = statCache?.reusable(path, allowZeroDevice)
      if (reused) {
        if (!pending && paths.length === 0) {
          consumeOne(reused)
          noteAiVaultScanWorkChanged(args.signal)
          return args.overflow?.settle()
        }
        return flushNativePending().then(() => {
          throwIfAiVaultScanCancelled(args.signal)
          consumeOne(reused)
          noteAiVaultScanWorkChanged(args.signal)
          return args.overflow?.settle()
        })
      }
    }
    paths.push(path)
    if (paths.length < NATIVE_DISCOVERY_BATCH_SIZE) {
      return
    }
    return finishPending().then(() => {
      pending = readBatch(paths)
      paths = []
    })
  }

  async function readBatch(batch: readonly string[]): Promise<SessionFileObservation[]> {
    const groups: string[][] = []
    const groupSize = Math.ceil(batch.length / NATIVE_DISCOVERY_CONCURRENCY)
    for (let index = 0; index < batch.length; index += groupSize) {
      groups.push(batch.slice(index, index + groupSize))
    }
    const observations = await mapWithConcurrency(groups, NATIVE_DISCOVERY_CONCURRENCY, (group) =>
      withNativeDiscoverySlot(async () => {
        const files: SessionFileObservation[] = []
        // Break without rejecting an unawaited batch; consume propagates cancellation when it is awaited.
        for (const path of group) {
          if (args.signal?.aborted) {
            break
          }
          files.push(...(await observe(path)))
        }
        return files
      })
    )
    return observations.flat()
  }

  async function observe(path: string): Promise<SessionFileObservation[]> {
    const reused = statCache?.reusable(path, allowZeroDevice)
    const seen = reused ?? (await observeSessionFile(path, args.contentDependencyPath, args.signal))
    if (!reused) {
      statCache?.observed(path, 'file' in seen ? seen : null)
    }
    const excluded = 'file' in seen && (await args.excludeFile?.(seen.file, args.signal))
    return excluded ? [] : [seen]
  }

  async function readDirectoryListing(path: string, depth: number): Promise<DirectoryWalkListing> {
    const isRoot = depth === 0
    const listNativeDir = () =>
      withNativeDiscoverySlot(() => wslGatedReaddir(path, 'scan', args.signal))
    const statDir = () =>
      withNativeDiscoverySlot(() => directoryIdentity(path, isRoot, args.signal))
    const openRootSource = () => {
      if (isRoot) {
        source.close = openAiVaultScanSource(args.signal, args.agent)
      }
    }
    if (canUseLayoutCache && statCache) {
      if (statCache.canProbeDirectoryLayout(path)) {
        const observedAt = Date.now()
        const identity = await statDir()
        if (identity === 'not-directory' && !isRoot) {
          statCache.evictDirectoryLayout(path)
          return []
        }
        if (identity !== null && identity !== 'not-directory') {
          const cached = statCache.reuseDirectoryLayout(path, identity)
          if (cached) {
            openRootSource()
            return cached
          }
          let entries: Dirent[]
          try {
            entries = await listNativeDir()
          } catch (error) {
            statCache.evictDirectoryLayout(path)
            throw error
          }
          openRootSource()
          statCache.observeDirectoryLayout(path, identity, entries, observedAt)
          return entries
        }
        statCache.evictDirectoryLayout(path)
      }
      const observedAt = Date.now()
      const entries = await listNativeDir()
      openRootSource()
      if (statCache.canSeedDirectoryLayout(path, entries.length)) {
        const identity = await statDir()
        if (identity !== null && identity !== 'not-directory') {
          statCache.observeDirectoryLayout(path, identity, entries, observedAt)
        } else {
          statCache.evictDirectoryLayout(path)
          statCache.observeDirectory(path, null)
        }
      } else if (statCache.wantsDirectoryMtime(path, entries, allowZeroDevice)) {
        const mtimeMs = await withNativeDiscoverySlot(() => directoryMtime(path, args.signal))
        statCache.observeDirectory(path, mtimeMs)
      } else {
        statCache.observeDirectory(path, null)
      }
      return entries
    }

    const entries = native
      ? await listNativeDir()
      : await wslGatedReaddir(path, 'scan', args.signal)
    if (statCache?.wantsDirectoryMtime(path, entries, allowZeroDevice)) {
      const mtimeMs = native
        ? await withNativeDiscoverySlot(() => directoryMtime(path, args.signal))
        : await directoryMtime(path, args.signal)
      statCache.observeDirectory(path, mtimeMs)
    } else {
      statCache?.observeDirectory(path, null)
    }
    // Report a source only after its root directory can be listed.
    openRootSource()
    args.onDirectoryEntries?.(path, entries)
    return entries
  }

  try {
    try {
      await walkSessionDirectory(
        args.rootDir,
        args.agent,
        args.issues,
        {
          extensions: new Set(args.extensions),
          filePredicate: filePredicate && ((path) => filePredicate(path, args.rootDir)),
          directoryPredicate: args.directoryPredicate,
          signal: args.signal
        },
        native
          ? queueNativeFile
          : async (path) => {
              consume(await observe(path))
              await args.overflow?.settle()
            },
        0,
        readDirectoryListing
      )
    } finally {
      // One read batch overlaps directory traversal; commit in traversal order.
      await flushNativePending()
    }
  } catch (err) {
    throwIfAiVaultScanCancelled(args.signal)
    // Contain WSL refusal to this root so Promise.all preserves healthy agents in the same scan.
    if (!(err instanceof WslTranscriptFsError)) {
      throw err
    }
    recordSessionScanIssue(args.issues, {
      agent: args.agent,
      path: args.rootDir,
      ...scanIssueTextFromError(err)
    })
    return { agent: args.agent, rootDir: args.rootDir, files: [] }
  } finally {
    source.close()
  }
  if (selectFiles && collectedForSelect) {
    for (const file of selectFiles(collectedForSelect)) {
      if (files.wouldRetain(file.mtimeMs) || scopeFiles || args.overflow) {
        keepOverflow(files.add(file))
        await args.overflow?.settle()
      }
    }
  }
  return { agent: args.agent, rootDir: args.rootDir, files: files.newest(), scopeFiles }
}

/** Collecting form for callers that want every match; bounded scans stream. */
export async function walkSessionFiles(
  dirPath: string,
  agent: AiVaultAgent,
  issues: AiVaultScanIssue[],
  options: SessionFileWalkOptions
): Promise<string[]> {
  const files: string[] = []
  await forEachSessionFile(dirPath, agent, issues, options, async (path) => {
    files.push(path)
  })
  return files
}

/** Streams matches to `onFile` so a bounded consumer never retains the whole tree. */
export async function forEachSessionFile(
  dirPath: string,
  agent: AiVaultAgent,
  issues: AiVaultScanIssue[],
  options: SessionFileWalkOptions,
  onFile: (path: string) => void | Promise<void>,
  depth = 0
): Promise<void> {
  await walkSessionDirectory(dirPath, agent, issues, options, onFile, depth)
}

async function walkSessionDirectory(
  dirPath: string,
  agent: AiVaultAgent,
  issues: AiVaultScanIssue[],
  options: SessionFileWalkOptions,
  onFile: (path: string) => void | Promise<void>,
  depth: number,
  readListing?: (dirPath: string, depth: number) => Promise<DirectoryWalkListing>
): Promise<void> {
  options.signal?.throwIfAborted()
  let entries: DirectoryWalkListing
  try {
    entries = readListing
      ? await readListing(dirPath, depth)
      : options.readDirectory
        ? await options.readDirectory(dirPath)
        : await wslGatedReaddir(dirPath, 'scan', options.signal)
  } catch (error) {
    options.signal?.throwIfAborted()
    // Propagate gate refusal so stalled distros are not reported as empty trees.
    const ignorable = depth > 0 ? isAbsentForUserError(error) : isMissingTranscriptPathError(error)
    if (error instanceof WslTranscriptFsError || (options.strictErrors && !ignorable)) {
      throw error
    }
    return
  }

  if (isCachedDirectoryLayout(entries)) {
    const { names, kinds } = entries
    for (let i = 0; i < names.length; i += 1) {
      options.signal?.throwIfAborted()
      const name = names[i]!
      const kind = kinds[i]
      if (kind === DIR_ENTRY_DIR) {
        if (options.directoryPredicate?.(name, depth) ?? true) {
          await walkSessionDirectory(
            join(dirPath, name),
            agent,
            issues,
            options,
            onFile,
            depth + 1,
            readListing
          )
        }
        continue
      }
      if (kind === DIR_ENTRY_FILE && options.extensions.has(extname(name).toLowerCase())) {
        const fullPath = join(dirPath, name)
        if (options.filePredicate?.(fullPath) ?? true) {
          const observation = onFile(fullPath)
          if (observation) {
            await observation
          }
        }
      }
    }
    return
  }

  for (const entry of entries) {
    options.signal?.throwIfAborted()
    const fullPath = join(dirPath, entry.name)
    if (entry.isDirectory()) {
      if (options.directoryPredicate?.(entry.name, depth) ?? true) {
        await walkSessionDirectory(fullPath, agent, issues, options, onFile, depth + 1, readListing)
      }
      continue
    }
    if (
      entry.isFile() &&
      options.extensions.has(extname(entry.name).toLowerCase()) &&
      (options.filePredicate?.(fullPath) ?? true)
    ) {
      const observation = onFile(fullPath)
      if (observation) {
        await observation
      }
    }
  }
}
