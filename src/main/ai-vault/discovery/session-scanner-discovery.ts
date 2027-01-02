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
  type SessionDiscoveredFile,
  type SessionDiscoveryStatCache
} from './session-discovery-stat-cache'
import {
  directoryIdentity,
  directoryMtime,
  observeSessionFile,
  type SessionFileObservation
} from './session-file-observation'
import { StatReuseBypass, type StatReuseBypassMatcher } from './session-stat-reuse-bypass'

const NATIVE_DISCOVERY_CONCURRENCY = 4
const NATIVE_DISCOVERY_BATCH_SIZE = 16
const nativeDiscoverySlots = new PrioritySemaphore(8)

type DirectoryWalkListing = readonly Dirent[] | CachedDirectoryLayout

type DirectoryListingContext = {
  native: boolean
  agent: AiVaultAgent
  allowZeroDevice: boolean
  canReuseAnyFileStat: boolean
  statCache?: SessionDiscoveryStatCache
  onDirectoryEntries?: (dirPath: string, entries: readonly Dirent[]) => void
  excludeFile?: unknown
  source: { close: () => void }
  signal?: AbortSignal
}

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
  hasContentDependency?: (path: string) => boolean
  directoryPredicate?: (name: string, depth: number) => boolean
  excludeFile?: (file: Omit<FileWithMtime, 'modifiedAt'>, signal?: AbortSignal) => Promise<boolean>
  // Sees each listing the walk already made, so callers can read layout without another readdir.
  onDirectoryEntries?: (dirPath: string, entries: readonly Dirent[]) => void
  // A scoped scan walks every file this agent has, not only the newest `limit`.
  keepScopeFiles?: boolean
  // Unlimited scans stream files past `limit` here instead of keeping them.
  overflow?: UnlimitedOverflowSink
  statCache?: SessionDiscoveryStatCache
  bypassStatReuse?: Promise<StatReuseBypassMatcher | null>
  signal?: AbortSignal
}): Promise<SessionFileDiscovery> {
  const { filePredicate, selectFiles, statCache } = args
  const files = new SessionNewestFiles(args.limit)
  const collectedForSelect: FileWithMtime[] | null = selectFiles ? [] : null
  const scopeFiles: FileWithMtime[] | undefined = args.keepScopeFiles ? [] : undefined
  let refusedSidecar = false
  let paths: string[] = []
  let pending: Promise<SessionFileObservation[]> | null = null
  const native = !isWslUncPath(args.rootDir)
  // Directory layouts stay cached for sidecar agents; only sidecar-bearing files always restat.
  const canReuseAnyFileStat = !args.contentDependencyPath || args.hasContentDependency !== undefined
  const canReuseFileStat = (path: string): boolean =>
    !args.contentDependencyPath || args.hasContentDependency?.(path) === false
  const allowZeroDevice = args.agent !== 'codex'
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

  async function flushPending(): Promise<void> {
    await finishPending()
    if (paths.length) {
      const batch = paths
      paths = []
      consume(await readBatch(batch))
      await args.overflow?.settle()
    }
  }

  function pushNativePath(path: string): void | Promise<void> {
    paths.push(path)
    if (paths.length < NATIVE_DISCOVERY_BATCH_SIZE) {
      return
    }
    return finishPending().then(() => {
      pending = readBatch(paths)
      paths = []
    })
  }

  function deliverReused(entries: readonly SessionDiscoveredFile[]): void | Promise<void> {
    consume(entries)
    return args.overflow?.settle()
  }

  const statReuseBypass = new StatReuseBypass(args.bypassStatReuse, {
    deliver: deliverReused,
    flushDeliver: (entry) =>
      !pending && paths.length === 0
        ? deliverReused([entry])
        : flushPending().then(() => deliverReused([entry])),
    queueBypassed: pushNativePath,
    signal: args.signal
  })

  function queueNativeFile(
    path: string,
    layout?: CachedDirectoryLayout,
    entryIndex?: number
  ): void | Promise<void> {
    const reused =
      args.excludeFile || !canReuseFileStat(path)
        ? undefined
        : layout !== undefined && entryIndex !== undefined
          ? statCache?.reusableLayoutEntry(layout, entryIndex, path, allowZeroDevice)
          : statCache?.reusable(path, allowZeroDevice)
    return reused ? statReuseBypass.queueReused(reused) : pushNativePath(path)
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
          files.push(...(await observe(path, !args.excludeFile)))
        }
        return files
      })
    )
    return observations.flat()
  }

  async function observe(path: string, skipReuse = false): Promise<SessionFileObservation[]> {
    const canReuse = canReuseFileStat(path)
    const maybeReused =
      skipReuse || !canReuse
        ? undefined
        : statReuseBypass.resolveReusable(statCache?.reusable(path, allowZeroDevice), path)
    const reused = maybeReused && 'then' in maybeReused ? await maybeReused : maybeReused
    if (!reused && args.signal?.aborted) {
      return []
    }
    const seen = reused ?? (await observeSessionFile(path, args.contentDependencyPath, args.signal))
    if (!reused && canReuse) {
      statCache?.observed(path, 'file' in seen ? seen : null)
    }
    const excluded = 'file' in seen && (await args.excludeFile?.(seen.file, args.signal))
    return excluded ? [] : [seen]
  }

  const directoryContext = {
    ...args,
    native,
    allowZeroDevice,
    canReuseAnyFileStat,
    statCache,
    source
  }

  try {
    try {
      await walkSessionDirectory(
        args.rootDir,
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
        (path, depth) => readSessionDirectoryListing(path, depth, directoryContext)
      )
      await statReuseBypass.drain()
    } finally {
      statReuseBypass.clear()
      // One read batch overlaps directory traversal; commit in traversal order.
      await flushPending()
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

async function readSessionDirectoryListing(
  path: string,
  depth: number,
  ctx: DirectoryListingContext
): Promise<DirectoryWalkListing> {
  if (ctx.statCache && ctx.native && !ctx.onDirectoryEntries && !ctx.excludeFile) {
    return readCachedNativeDirectoryListing(path, depth === 0, ctx.statCache, ctx)
  }
  const entries = ctx.native
    ? await withNativeDiscoverySlot(() => wslGatedReaddir(path, 'scan', ctx.signal))
    : await wslGatedReaddir(path, 'scan', ctx.signal)
  if (
    ctx.canReuseAnyFileStat &&
    ctx.statCache?.wantsDirectoryMtime(path, entries, ctx.allowZeroDevice)
  ) {
    const mtimeMs = ctx.native
      ? await withNativeDiscoverySlot(() => directoryMtime(path, ctx.signal))
      : await directoryMtime(path, ctx.signal)
    ctx.statCache.observeDirectory(path, mtimeMs)
  } else {
    ctx.statCache?.observeDirectory(path, null)
  }
  // Report a source only after its root directory can be listed.
  if (depth === 0) {
    ctx.source.close = openAiVaultScanSource(ctx.signal, ctx.agent)
  }
  ctx.onDirectoryEntries?.(path, entries)
  return entries
}

async function readCachedNativeDirectoryListing(
  path: string,
  isRoot: boolean,
  statCache: SessionDiscoveryStatCache,
  ctx: DirectoryListingContext
): Promise<DirectoryWalkListing> {
  const { signal } = ctx
  const listDir = () => withNativeDiscoverySlot(() => wslGatedReaddir(path, 'scan', signal))
  const statDir = () => withNativeDiscoverySlot(() => directoryIdentity(path, isRoot, signal))
  const openRoot = () => {
    if (isRoot) {
      ctx.source.close = openAiVaultScanSource(signal, ctx.agent)
    }
  }
  const canProbe = statCache.canProbeDirectoryLayout(path)
  if (canProbe || statCache.canSeedDirectoryLayout(path)) {
    const observedAt = Date.now()
    const identity = await statDir()
    if (identity === 'not-directory' && !isRoot) {
      statCache.evictDirectoryLayout(path)
      return []
    }
    if (identity && identity !== 'not-directory') {
      const layoutOnly = !ctx.canReuseAnyFileStat
      if (canProbe) {
        const cached = statCache.reuseDirectoryLayout(path, identity, layoutOnly)
        if (cached) {
          openRoot()
          return cached
        }
      }
      try {
        const entries = await listDir()
        openRoot()
        statCache.observeDirectoryLayout(path, identity, entries, observedAt, layoutOnly)
        return entries
      } catch (error) {
        statCache.evictDirectoryLayout(path)
        throw error
      }
    }
    statCache.evictDirectoryLayout(path)
  }
  const entries = await listDir()
  openRoot()
  if (
    ctx.canReuseAnyFileStat &&
    statCache.wantsDirectoryMtime(path, entries, ctx.allowZeroDevice)
  ) {
    const mtimeMs = await withNativeDiscoverySlot(() => directoryMtime(path, signal))
    statCache.observeDirectory(path, mtimeMs)
    return entries
  }
  statCache.observeDirectory(path, null)
  return entries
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
  _agent: AiVaultAgent,
  _issues: AiVaultScanIssue[],
  options: SessionFileWalkOptions,
  onFile: (path: string) => void | Promise<void>,
  depth = 0
): Promise<void> {
  await walkSessionDirectory(dirPath, options, onFile, depth)
}

async function walkSessionDirectory(
  dirPath: string,
  options: SessionFileWalkOptions,
  onFile: (
    path: string,
    layout?: CachedDirectoryLayout,
    entryIndex?: number
  ) => void | Promise<void>,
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

  const count = isCachedDirectoryLayout(entries) ? entries.names.length : entries.length
  for (let i = 0; i < count; i += 1) {
    options.signal?.throwIfAborted()
    let name: string
    let isDir: boolean
    let isFile: boolean
    if (isCachedDirectoryLayout(entries)) {
      name = entries.names[i]!
      const kind = entries.kinds[i]
      isDir = kind === DIR_ENTRY_DIR
      isFile = kind === DIR_ENTRY_FILE
    } else {
      const entry = entries[i]!
      name = entry.name
      isDir = entry.isDirectory()
      isFile = entry.isFile()
    }
    if (isDir) {
      if (options.directoryPredicate?.(name, depth) ?? true) {
        await walkSessionDirectory(join(dirPath, name), options, onFile, depth + 1, readListing)
      }
      continue
    }
    if (isFile && options.extensions.has(extname(name).toLowerCase())) {
      const fullPath = join(dirPath, name)
      if (options.filePredicate?.(fullPath) ?? true) {
        const observation = isCachedDirectoryLayout(entries)
          ? onFile(fullPath, entries, i)
          : onFile(fullPath)
        if (observation) {
          await observation
        }
      }
    }
  }
}
