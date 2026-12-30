import {
  FileInventoryBudget,
  FileInventoryCapacityError
} from '#shared/file-listing/file-inventory-budget'
import { quickOpenListingPathFilter } from '#shared/quick-open/quick-open-listing-path-filter'
import { RipgrepFilenameDecoder } from '#shared/file-listing/ripgrep-filename-decoder'
import { sep } from 'node:path'
import type { RuntimeStore as Store } from '../../runtime/construction/runtime-store-contract'
import { resolveAuthorizedPath } from '../access/filesystem-auth'
import { resolveBundledRipgrepWslRouting } from '../../ripgrep/bundled-ripgrep-wsl-routing'
import { getLocalGitOptionsForRegisteredWorktree } from '../../workspaces/execution-host/local-worktree-runtime-options'
import { buildRgArgsForQuickOpen } from '#shared/quick-open/quick-open-filter'
import {
  limitQuickOpenFilesBySerializedBytes,
  serializedQuickOpenPathBytes
} from '#shared/quick-open/quick-open-transport-budget'
import { bundledRipgrepUnavailableError } from '../../ripgrep/bundled-ripgrep-path'
import { spawnBundledRipgrep } from '../../ripgrep/bundled-ripgrep-spawn'
import {
  isDroppableIgnoredPassFailure,
  quickOpenListingExcludePrefixes,
  runQuickOpenListingPasses
} from './quick-open-listing-plan'
import { assertBundledRipgrepRootDistroRunning } from '../../ripgrep/bundled-ripgrep-wsl-distro-gate'
import {
  absorbPendingRipgrepSpawnError,
  isRipgrepUnavailableExit,
  classifySynchronousRipgrepSpawnFailure,
  isRipgrepMissingCwdExit,
  isRipgrepSpawnCwdUsable,
  isTransientRipgrepSpawnError,
  killSpawnedRipgrepProcess,
  ripgrepMissingCwdError,
  RipgrepUnavailableError
} from '#shared/ripgrep/ripgrep-process-availability'
import * as listingCancellation from '#shared/file-listing/file-listing-cancellation'
import {
  finishFilesystemListingProcesses,
  type FilesystemListingProcess
} from './filesystem-listing-process-cleanup'
import {
  createListingNameMatcher,
  readListingFilenameChunk,
  resolveListingRelativePath
} from './filesystem-listing-filenames'

function prioritizeLiteralMatches(
  files: ReadonlySet<string>,
  initials: ReadonlySet<string>,
  maxResults: number | undefined
): string[] {
  const result = Array.from(files)
  for (const path of initials) {
    if (maxResults !== undefined && result.length >= maxResults) {
      break
    }
    result.push(path)
  }
  return result
}

export async function listQuickOpenFiles(
  rootPath: string,
  store: Store,
  excludePaths?: string[],
  signal?: AbortSignal,
  maxResults?: number,
  maxSerializedBytes?: number,
  /** Applied before `maxResults`, so the cap counts matches rather than scanned files. */
  nameFilterTokens?: readonly string[],
  options: { includeIgnored?: boolean; followSymlinks?: boolean; candidatePaths?: string[] } = {}
): Promise<string[]> {
  listingCancellation.throwIfFileListingCancelled(signal)
  await assertBundledRipgrepRootDistroRunning(rootPath, store, options)
  const authorizedRootPath = await resolveAuthorizedPath(rootPath, store)
  const { wslDistro, wslDistroForOutput } = resolveBundledRipgrepWslRouting(
    authorizedRootPath,
    getLocalGitOptionsForRegisteredWorktree(store, rootPath, authorizedRootPath).wslDistro,
    { followSymlinks: options.followSymlinks }
  )

  // Exclude nested linked worktrees so listing the main repo root cannot traverse every checkout.
  const excludePathPrefixes = quickOpenListingExcludePrefixes(
    rootPath,
    authorizedRootPath,
    excludePaths
  )
  const includePath = quickOpenListingPathFilter(excludePathPrefixes, options.candidatePaths)
  const nameMatcher = createListingNameMatcher(nameFilterTokens)

  const inventoryBudget =
    maxResults === undefined && maxSerializedBytes === undefined ? new FileInventoryBudget() : null
  const files = new Set<string>()
  // Initials may fill spare slots, but must never stop rg before a later literal hit.
  const initials = new Set<string>()
  let initialsBytes = 0
  let serializedBytes = 2
  const children: FilesystemListingProcess[] = []
  // WSL rg may emit absolute Linux paths; distro identity comes from UNC paths or project runtime.
  const { primary, ignoredPass } = buildRgArgsForQuickOpen({
    // Use a relative search root so root-relative exclusion globs prune traversal instead of only filtering output.
    searchRoot: '.',
    followSymlinks: options.followSymlinks,
    excludePathPrefixes,
    // Normalize Windows output to forward slashes.
    forceSlashSeparator: sep === '\\'
  })

  const runRg = (args: string[]): Promise<void> =>
    new Promise((resolve, reject) => {
      listingCancellation.throwIfFileListingCancelled(signal)
      const filenameDecoder = new RipgrepFilenameDecoder((error) => {
        killSpawnedRipgrepProcess(child)
        finish(error)
      }, Boolean(wslDistroForOutput))
      let done = false
      let parseablePathCount = 0
      let processErrorObserved = false
      let unavailableExitObserved = false

      const processLine = (
        rawLine: string,
        chunkIsLowercase = false,
        chunkIsComposed = false
      ): boolean => {
        const relPath = resolveListingRelativePath(rawLine, authorizedRootPath, wslDistroForOutput)
        if (relPath === null) {
          return false
        }
        parseablePathCount++
        if (!includePath(relPath) || files.has(relPath)) {
          return false
        }
        const kind = nameMatcher?.matchKind(
          relPath,
          chunkIsLowercase,
          chunkIsComposed,
          maxResults === undefined || files.size + initials.size < maxResults
        )
        if (kind === false) {
          return false
        }
        if (kind === 'initials' && !inventoryBudget) {
          if (initials.has(relPath)) {
            return false
          }
          if (maxSerializedBytes !== undefined) {
            const bytes =
              serializedQuickOpenPathBytes(relPath) + (files.size + initials.size ? 1 : 0)
            if (serializedBytes + initialsBytes + bytes > maxSerializedBytes) {
              return false
            }
            initialsBytes += bytes
          }
          initials.add(relPath)
          return false
        }
        if (maxResults !== undefined && files.size >= maxResults) {
          return true
        }
        if (maxSerializedBytes !== undefined) {
          const nextBytes = serializedQuickOpenPathBytes(relPath) + (files.size === 0 ? 0 : 1)
          if (serializedBytes + nextBytes > maxSerializedBytes) {
            return true
          }
          serializedBytes += nextBytes
        }
        try {
          inventoryBudget?.record(relPath)
        } catch (error) {
          files.clear()
          finishFilesystemListingProcesses(
            children,
            error instanceof Error ? error : new FileInventoryCapacityError()
          )
          return true
        }
        files.add(relPath)
        return maxResults !== undefined && files.size >= maxResults
      }

      // A synchronous spawn failure has no child to clean up.
      let child: ReturnType<typeof spawnBundledRipgrep>
      try {
        child = spawnBundledRipgrep(args, {
          cwd: authorizedRootPath,
          wslDistro,
          wslDistroForOutput,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch (error) {
        void classifySynchronousRipgrepSpawnFailure(error, authorizedRootPath).then(reject, reject)
        return
      }
      let timer: ReturnType<typeof setTimeout>
      const handleStdoutData = (chunk: Buffer | string): void => {
        const decoded = filenameDecoder.decode(chunk)
        if (decoded === null) {
          return
        }
        if (readListingFilenameChunk(decoded, nameMatcher?.usesUnicode === true, processLine)) {
          finishFilesystemListingProcesses(children)
        }
      }
      const handleStderrData = (): void => {
        /* drain */
      }
      const handleError = (error: NodeJS.ErrnoException): void => {
        processErrorObserved = true
        // Resource pressure is transient, not a broken bundled installation.
        if (isTransientRipgrepSpawnError(error)) {
          finish(new Error(`rg could not start (${error.code}); try again`))
          return
        }
        if (isRipgrepUnavailableExit(child, null, null)) {
          // ENOENT may mean missing cwd; detach close first so its synchronous failure cannot race the async probe.
          child.off('close', handleClose)
          // A failed cwd probe must not strand the listing; preserve the prior classification.
          void isRipgrepSpawnCwdUsable(authorizedRootPath)
            .catch(() => true)
            .then((usable) => {
              finish(
                usable ? new RipgrepUnavailableError() : ripgrepMissingCwdError(authorizedRootPath)
              )
            })
          return
        }
        finish(new Error('rg failed to start'))
      }
      const handleClose = (code: number | null, signal: NodeJS.Signals | null): void => {
        // WSL missing-cwd codes exceed rg's 0/1/2; classify before the generic unavailable branch.
        if (isRipgrepMissingCwdExit(code)) {
          finish(ripgrepMissingCwdError(authorizedRootPath))
          return
        }
        if (
          isRipgrepUnavailableExit(child, code, signal, {
            classifyNativeLauncherExit: true
          })
        ) {
          unavailableExitObserved = true
          finish(new RipgrepUnavailableError())
          return
        }
        if (signal) {
          // Signal exits leave incomplete prefixes; never report them as successful listings.
          finish(new Error(`rg killed by ${signal}`))
          return
        }
        const lastName = filenameDecoder.finish()
        if (lastName === null) {
          return
        }
        if (lastName && processLine(lastName)) {
          finishFilesystemListingProcesses(children)
          return
        }
        if (code === 0 || code === 1 || (code === 2 && parseablePathCount > 0)) {
          // rg can return 2 for unreadable subdirectories while still listing
          // usable files from the rest of the root.
          finish()
        } else {
          finish(new Error(`rg exited with code ${code}`))
        }
      }
      const finish = (err?: Error): void => {
        if (done) {
          return
        }
        done = true
        clearTimeout(timer)
        // kill is advisory; detach closures so ignored signals cannot retain old scans.
        child.stdout?.off('data', handleStdoutData)
        child.stderr?.off('data', handleStderrData)
        child.off('error', handleError)
        child.off('close', handleClose)
        signal?.removeEventListener('abort', handleAbort)
        absorbPendingRipgrepSpawnError(child, {
          errorObserved: processErrorObserved,
          unavailableExitObserved
        })
        if (err) {
          reject(err)
        } else {
          resolve()
        }
      }
      const handleAbort = (): void => {
        killSpawnedRipgrepProcess(child)
        finish(listingCancellation.fileListingCancellationError(signal))
      }

      children.push({ child, isDone: () => done, finish })

      child.stdout?.on('data', handleStdoutData)
      child.stderr?.on('data', handleStderrData)
      child.once('error', handleError)
      child.once('close', handleClose)
      timer = setTimeout(() => {
        killSpawnedRipgrepProcess(child)
        finish(new Error('rg list timed out'))
      }, 10000)
      signal?.addEventListener('abort', handleAbort, { once: true })
      if (signal?.aborted) {
        handleAbort()
      }
    })

  try {
    await runQuickOpenListingPasses({
      runRg,
      primary,
      ignoredPass,
      includeIgnored: options.includeIgnored,
      singleBroadPass:
        options.candidatePaths !== undefined ||
        (maxResults === undefined && maxSerializedBytes === undefined),
      hasRoom: () =>
        (maxResults === undefined || files.size < maxResults) &&
        (maxSerializedBytes === undefined || serializedBytes < maxSerializedBytes),
      // A name-filtered listing keeps primary matches if the full-tree ignored pass times out.
      keepPrimaryOnIgnoredFailure: (err) =>
        Boolean(nameMatcher) && !signal?.aborted && isDroppableIgnoredPassFailure(err)
    })
  } catch (err) {
    finishFilesystemListingProcesses(children)
    throw err instanceof RipgrepUnavailableError ? bundledRipgrepUnavailableError() : err
  }
  const result = prioritizeLiteralMatches(files, initials, maxResults)
  return maxSerializedBytes === undefined
    ? result
    : limitQuickOpenFilesBySerializedBytes(result, maxSerializedBytes)
}
