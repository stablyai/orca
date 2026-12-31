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
import type { SessionDiscoveryStatCache } from './session-discovery-stat-cache'
import {
  directoryStamp,
  observeSessionFile,
  type SessionFileObservation
} from './session-file-observation'

const NATIVE_DISCOVERY_CONCURRENCY = 4
const NATIVE_DISCOVERY_BATCH_SIZE = 16
const nativeDiscoverySlots = new PrioritySemaphore(8)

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
  const source = { close: (): void => undefined }

  function consume(observations: readonly SessionFileObservation[]): void {
    // A stat the cancel cut short is not an unreadable file; never record it.
    throwIfAiVaultScanCancelled(args.signal)
    for (const observation of observations) {
      if ('issue' in observation) {
        recordSessionScanIssue(args.issues, {
          agent: args.agent,
          ...observation.issue
        })
        continue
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
      try {
        const modifiedAt = new Date(observation.file.mtimeMs)
        if (collectedForSelect) {
          collectedForSelect.push({
            ...observation.file,
            modifiedAt: modifiedAt.toISOString()
          })
        } else if (
          Number.isNaN(modifiedAt.getTime()) ||
          files.wouldRetain(observation.file.mtimeMs) ||
          scopeFiles ||
          args.overflow
        ) {
          keepOverflow(
            files.add({
              ...observation.file,
              modifiedAt: modifiedAt.toISOString()
            })
          )
        }
      } catch (err) {
        recordSessionScanIssue(args.issues, {
          agent: args.agent,
          path: observation.file.path,
          message: errorMessage(err)
        })
      }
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

  function queueNativeFile(path: string): void | Promise<void> {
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

  // Sidecars can change without their transcript, so agents with one always restat.
  const statCache = args.contentDependencyPath ? undefined : args.statCache

  async function observe(path: string): Promise<SessionFileObservation[]> {
    const reused = statCache?.reusable(path)
    const seen = reused ?? (await observeSessionFile(path, args.contentDependencyPath, args.signal))
    if (!reused) {
      statCache?.observed(path, 'file' in seen ? seen : null)
    }
    const excluded = 'file' in seen && (await args.excludeFile?.(seen.file, args.signal))
    return excluded ? [] : [seen]
  }

  async function readDirectory(path: string): Promise<readonly Dirent[]> {
    let entries: readonly Dirent[] | undefined
    if (statCache?.canProbeCachedDirectory(path)) {
      const stamp = native
        ? await withNativeDiscoverySlot(() => directoryStamp(path, args.signal))
        : await directoryStamp(path, args.signal)
      entries = statCache.reuseDirectoryEntries(path, stamp)
    }
    if (entries === undefined) {
      const listedAt = Date.now()
      const fresh = native
        ? await withNativeDiscoverySlot(() => wslGatedReaddir(path, 'scan', args.signal))
        : await wslGatedReaddir(path, 'scan', args.signal)
      entries = fresh
      if (statCache?.wantsDirectoryMtime(path, fresh)) {
        const stamp = native
          ? await withNativeDiscoverySlot(() => directoryStamp(path, args.signal))
          : await directoryStamp(path, args.signal)
        statCache.observeDirectory(path, stamp, fresh, listedAt)
      } else {
        statCache?.observeDirectory(path, null)
      }
    }
    // Report a source only after its root directory can be listed.
    if (path === args.rootDir) {
      source.close = openAiVaultScanSource(args.signal, args.agent)
    }
    args.onDirectoryEntries?.(path, entries)
    return entries
  }

  try {
    try {
      await forEachSessionFile(
        args.rootDir,
        args.agent,
        args.issues,
        {
          extensions: new Set(args.extensions),
          filePredicate: filePredicate && ((path) => filePredicate(path, args.rootDir)),
          directoryPredicate: args.directoryPredicate,
          signal: args.signal,
          readDirectory
        },
        native
          ? queueNativeFile
          : async (path) => {
              consume(await observe(path))
              await args.overflow?.settle()
            }
      )
    } finally {
      // One read batch overlaps directory traversal; commit in traversal order.
      await finishPending()
      if (paths.length) {
        consume(await readBatch(paths))
        await args.overflow?.settle()
      }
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
  options.signal?.throwIfAborted()
  let entries
  try {
    entries = options.readDirectory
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

  for (const entry of entries) {
    options.signal?.throwIfAborted()
    const fullPath = join(dirPath, entry.name)
    if (entry.isDirectory()) {
      if (options.directoryPredicate?.(entry.name, depth) ?? true) {
        await forEachSessionFile(fullPath, agent, issues, options, onFile, depth + 1)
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
