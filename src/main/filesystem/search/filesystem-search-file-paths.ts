import { getQuickOpenRgOutputMode } from '#shared/quick-open/quick-open-ripgrep-output-mode'
import { RipgrepFilenameDecoder } from '#shared/file-listing/ripgrep-filename-decoder'
import { sep } from 'node:path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { fileListingCancellationError } from '#shared/file-listing/file-listing-cancellation'
import {
  buildExcludePathPrefixes,
  buildRgArgsForQuickOpen,
  normalizeQuickOpenRgLine,
  shouldExcludeQuickOpenRelPath,
  shouldIncludeQuickOpenPath
} from '#shared/quick-open/quick-open-filter'
import {
  isQuickOpenQueryTooLarge,
  QuickOpenPathRanker
} from '#shared/quick-open/quick-open-path-search'
import {
  absorbPendingRipgrepSpawnError,
  isRipgrepUnavailableExit,
  classifySynchronousRipgrepSpawnFailure,
  isRipgrepMissingCwdExit,
  isRipgrepSpawnCwdUsable,
  isTransientRipgrepSpawnError,
  killSpawnedRipgrepProcess,
  ripgrepMissingCwdError,
  RipgrepLaunchFailureError,
  RipgrepUnavailableError
} from '#shared/ripgrep/ripgrep-process-availability'
import {
  createNormalizedPathInsideOrEqualMatcher,
  isDotfileRelativePath,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { resolveBundledRipgrepWslRouting } from '../../ripgrep/bundled-ripgrep-wsl-routing'
import { resolveAuthorizedPath } from '../access/filesystem-auth'
import { getLocalGitOptionsForRegisteredWorktree } from '../../workspaces/execution-host/local-worktree-runtime-options'
import { FILE_INVENTORY_MAX_PATH_BYTES } from '#shared/file-listing/file-inventory-budget'
import { isUtf8ByteLengthWithinLimit } from '#shared/text/utf8-byte-limits'
import { readListingFilenameChunk } from './filesystem-listing-filenames'
import { bundledRipgrepUnavailableError } from '../../ripgrep/bundled-ripgrep-path'
import { spawnBundledRipgrep } from '../../ripgrep/bundled-ripgrep-spawn'
import { assertBundledRipgrepRootDistroRunning } from '../../ripgrep/bundled-ripgrep-wsl-distro-gate'

export type QuickOpenFilePathSearchResult = {
  paths: string[]
  totalCount: number
  truncated: boolean
}

/** Matches like the Explorer's own folder check: any NFC/NFD spelling, and any case on a Windows root. */
function createScopeMatcher(rootPath: string, scopePath: string): (relPath: string) => boolean {
  const rootPrefix = `${rootPath.replace(/\/+$/, '')}/`
  const isInside = createNormalizedPathInsideOrEqualMatcher(rootPrefix + scopePath)
  return (relPath) => isInside(normalizeRuntimePathForComparison(rootPrefix + relPath))
}

export async function searchQuickOpenFilePaths(
  rootPath: string,
  store: RuntimeStore,
  args: {
    includeIgnored?: boolean
    followSymlinks?: boolean
    query: string
    limit: number
    excludePaths?: string[]
    scopePath?: string
    hideDotfiles?: boolean
    signal?: AbortSignal
  },
  acceptPath?: (path: string) => boolean
): Promise<QuickOpenFilePathSearchResult> {
  if (args.limit <= 0 || !args.query.trim() || isQuickOpenQueryTooLarge(args.query)) {
    return { paths: [], totalCount: 0, truncated: false }
  }
  await assertBundledRipgrepRootDistroRunning(rootPath, store, {
    followSymlinks: args.followSymlinks
  })
  const authorizedRootPath = await resolveAuthorizedPath(rootPath, store)
  const localGitOptions = getLocalGitOptionsForRegisteredWorktree(
    store,
    rootPath,
    authorizedRootPath
  )
  const { wslDistro, wslDistroForOutput } = resolveBundledRipgrepWslRouting(
    authorizedRootPath,
    localGitOptions.wslDistro,
    { followSymlinks: args.followSymlinks }
  )

  const excludePathPrefixes = [
    ...new Set([
      ...buildExcludePathPrefixes(rootPath, args.excludePaths),
      ...buildExcludePathPrefixes(authorizedRootPath, args.excludePaths)
    ])
  ]
  const { primary, ignoredPass } = buildRgArgsForQuickOpen({
    searchRoot: '.',
    followSymlinks: args.followSymlinks,
    excludePathPrefixes,
    forceSlashSeparator: sep === '\\'
  })
  const isInScope = args.scopePath ? createScopeMatcher(rootPath, args.scopePath) : undefined
  // Fresh ranker per attempt so a retry cannot double-count paths from the aborted scan.
  const scanOnce = async (): Promise<QuickOpenFilePathSearchResult> => {
    const ranker = new QuickOpenPathRanker(args.query, args.limit, acceptPath)
    await scanRipgrepPaths({
      args: args.includeIgnored === false ? primary : ignoredPass,
      authorizedRootPath,
      excludePathPrefixes,
      wslDistro,
      ranker,
      isInScope,
      isVisible: args.hideDotfiles ? (path) => !isDotfileRelativePath(path, rootPath) : undefined,
      signal: args.signal,
      wslDistroForOutput
    })
    const result = ranker.result()
    return { ...result, truncated: result.totalCount > args.limit }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await scanOnce()
    } catch (error) {
      if (error instanceof RipgrepUnavailableError) {
        throw bundledRipgrepUnavailableError()
      }
      // Superseding aborts still owe cancellation after a scan rejection.
      if (args.signal?.aborted) {
        throw fileListingCancellationError(args.signal)
      }
      // Retry transient fork/exec pressure so Quick Open need not wait for another query.
      if (!(error instanceof RipgrepLaunchFailureError) || attempt > 0) {
        throw error
      }
    }
  }
  throw new Error('unreachable Quick Open retry state')
}

function scanRipgrepPaths(args: {
  args: string[]
  authorizedRootPath: string
  excludePathPrefixes: readonly string[]
  wslDistro?: string
  ranker: QuickOpenPathRanker
  isInScope?: (relPath: string) => boolean
  isVisible?: (relPath: string) => boolean
  signal?: AbortSignal
  wslDistroForOutput?: string
}): Promise<void> {
  if (args.signal?.aborted) {
    return Promise.reject(fileListingCancellationError(args.signal))
  }
  return new Promise((resolve, reject) => {
    const filenameDecoder = new RipgrepFilenameDecoder((error) => {
      killSpawnedRipgrepProcess(child)
      finish(error)
    }, Boolean(args.wslDistroForOutput))
    let done = false
    let parseablePathCount = 0
    let processErrorObserved = false
    let unavailableExitObserved = false
    let child: ReturnType<typeof spawnBundledRipgrep>
    try {
      child = spawnBundledRipgrep(args.args, {
        cwd: args.authorizedRootPath,
        wslDistro: args.wslDistro,
        wslDistroForOutput: args.wslDistroForOutput,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      // Classify synchronous failures too, including file-shaped roots returning ENOTDIR.
      void classifySynchronousRipgrepSpawnFailure(error, args.authorizedRootPath).then(
        reject,
        reject
      )
      return
    }
    let timer: ReturnType<typeof setTimeout>

    const processLine = (rawLine: string): void => {
      const translated =
        args.wslDistroForOutput && rawLine.startsWith('/')
          ? toWindowsWslPath(rawLine, args.wslDistroForOutput)
          : rawLine
      const relPath = normalizeQuickOpenRgLine(
        translated,
        getQuickOpenRgOutputMode(rawLine, translated, args.authorizedRootPath)
      )
      if (relPath === null) {
        return
      }
      parseablePathCount++
      if (
        shouldIncludeQuickOpenPath(relPath) &&
        (!args.isVisible || args.isVisible(relPath)) &&
        !shouldExcludeQuickOpenRelPath(relPath, args.excludePathPrefixes) &&
        (!args.isInScope || args.isInScope(relPath))
      ) {
        args.ranker.consider(relPath)
      }
    }
    const cleanup = (): void => {
      clearTimeout(timer)
      child.stdout?.off('data', handleStdoutData)
      child.stderr?.off('data', handleStderrData)
      child.off('error', handleError)
      child.off('close', handleClose)
      args.signal?.removeEventListener('abort', handleAbort)
      absorbPendingRipgrepSpawnError(child, {
        errorObserved: processErrorObserved,
        unavailableExitObserved
      })
    }
    const finish = (error?: Error): void => {
      if (done) {
        return
      }
      done = true
      cleanup()
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const handleStdoutData = (chunk: Buffer | string): void => {
      const decoded = filenameDecoder.decode(chunk)
      if (decoded === null) {
        return
      }
      const foundPathTooLarge = readListingFilenameChunk(decoded, false, (path) => {
        if (!isUtf8ByteLengthWithinLimit(path, FILE_INVENTORY_MAX_PATH_BYTES)) {
          return true
        }
        processLine(path)
        return false
      })
      if (foundPathTooLarge) {
        killSpawnedRipgrepProcess(child)
        finish(new Error('Quick Open file path exceeds the listing limit'))
        return
      }
      // libuv reads up to 32 chunks in a row; one per turn keeps the main thread responsive.
      child.stdout?.pause()
      setImmediate(() => child.stdout?.resume())
    }
    const handleStderrData = (): void => {
      /* drain */
    }
    const handleError = (error: NodeJS.ErrnoException): void => {
      processErrorObserved = true
      if (isTransientRipgrepSpawnError(error)) {
        finish(new RipgrepLaunchFailureError(`rg failed to start (${error.code})`))
        return
      }
      if (!isRipgrepUnavailableExit(child, null, null)) {
        finish(new Error(`rg failed to start${error.code ? ` (${error.code})` : ''}`))
        return
      }
      // ENOENT may mean missing cwd; detach close first so its synchronous failure cannot race the async probe.
      child.off('close', handleClose)
      // A failed cwd probe must not strand the search; preserve the prior classification.
      void isRipgrepSpawnCwdUsable(args.authorizedRootPath)
        .catch(() => true)
        .then((usable) => {
          finish(
            usable ? new RipgrepUnavailableError() : ripgrepMissingCwdError(args.authorizedRootPath)
          )
        })
    }
    const handleClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      // WSL missing-cwd code 97 would otherwise be classified as a broken install.
      if (isRipgrepMissingCwdExit(code)) {
        finish(ripgrepMissingCwdError(args.authorizedRootPath))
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
        finish(new Error(`rg killed by ${signal}`))
        return
      }
      const trailingPath = filenameDecoder.finish()
      if (trailingPath === null) {
        return
      }
      if (trailingPath) {
        processLine(trailingPath)
      }
      finish(
        code === 0 || code === 1 || (code === 2 && parseablePathCount > 0)
          ? undefined
          : new Error(`rg exited with code ${code}`)
      )
    }
    const handleAbort = (): void => {
      killSpawnedRipgrepProcess(child)
      finish(fileListingCancellationError(args.signal))
    }

    child.stdout?.on('data', handleStdoutData)
    child.stderr?.on('data', handleStderrData)
    child.once('error', handleError)
    child.once('close', handleClose)
    args.signal?.addEventListener('abort', handleAbort, { once: true })
    timer = setTimeout(() => {
      killSpawnedRipgrepProcess(child)
      finish(new Error('rg file-path search timed out'))
    }, 10_000)
    if (args.signal?.aborted) {
      handleAbort()
    }
  })
}
