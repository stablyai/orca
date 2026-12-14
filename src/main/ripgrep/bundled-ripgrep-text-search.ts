import type { ChildProcess } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import type { SearchOptions, SearchResult } from '../../shared/file-search/code-search-types'
import { RipgrepSearchDiagnostics } from '../../shared/ripgrep/ripgrep-search-diagnostics'
import { SearchSubprocessLineAccumulator } from '../../shared/process-streams/search-subprocess-lines'
import {
  throwIfSignalAborted,
  abortSignalReason
} from '../../shared/concurrency/abort-signal-reason'
import {
  buildRgArgs,
  createAccumulator,
  DEFAULT_SEARCH_MAX_RESULTS,
  finalize,
  ingestRgJsonLine,
  SEARCH_TIMEOUT_MS
} from '../../shared/file-search/text-search'
import { singleIncludeFolderSegments } from '../../shared/file-search/text-search-glob-patterns'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { realFolderUnderRoot } from '../filesystem/real-folder-under-root'
import {
  absorbPendingRipgrepSpawnError,
  classifySynchronousRipgrepSpawnFailure,
  isRipgrepMissingCwdExit,
  isRipgrepSpawnCwdUsable,
  isRipgrepUnavailableExit,
  isTransientRipgrepSpawnError,
  ripgrepMissingCwdError
} from '../../shared/ripgrep/ripgrep-process-availability'
import { toWindowsWslPath } from '../../shared/file-access/wsl-paths'
import { bundledRipgrepUnavailableError } from './bundled-ripgrep-path'
import { spawnBundledRipgrep } from './bundled-ripgrep-spawn'
import { stopBundledRipgrep } from './bundled-ripgrep-stop'

// NTFS permits POSIX-created names/types Windows rg cannot open (1/2/1920); skip them without truncating the search.
const WINDOWS_UNOPENABLE_PATH_OS_ERRORS: ReadonlySet<number> = new Set([1, 2, 1920])
// EPERM (macOS privacy-protected folders), ENOENT (deleted mid-scan), EACCES (unreadable files).
const POSIX_UNOPENABLE_PATH_OS_ERRORS: ReadonlySet<number> = new Set([1, 2, 13])

function ignoreCompletedSearchTerminationError(): void {}

const FOLDER_CHECK_TIMEOUT_MS = 2_000

// Why: rg lets an include --glob override .gitignore, so `app/**` would also search app/node_modules; a path argument does not.
// rg follows a link named as a path, so only a real folder inside the root qualifies.
async function includedFolderTarget(
  rootPath: string,
  includePattern: string | undefined
): Promise<string | null> {
  const segments = singleIncludeFolderSegments(includePattern ?? '')
  // WSL refuses file access to its drive mounts over UNC; their drive path opens the same folder.
  const fsRoot = windowsFsPath(rootPath)
  const realRoot = segments && (await realpath(fsRoot).catch(() => null))
  return realRoot && (await realFolderUnderRoot(fsRoot, realRoot, segments)) === 'real'
    ? segments.join('/')
    : null
}

/** A stalled disk must not hold the search: cancelling ends the wait, and a failed or slow check keeps the include glob. */
async function checkIncludedFolder(
  rootPath: string,
  includePattern: string | undefined,
  signal: AbortSignal | undefined
): Promise<string | null> {
  let stopWaiting = (): void => {}
  const stopped = new Promise<null>((resolve) => {
    stopWaiting = () => resolve(null)
  })
  const timer = setTimeout(stopWaiting, FOLDER_CHECK_TIMEOUT_MS)
  signal?.addEventListener('abort', stopWaiting, { once: true })
  try {
    return await Promise.race([
      includedFolderTarget(rootPath, includePattern).catch(() => null),
      stopped
    ])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stopWaiting)
  }
}

export async function runBundledRipgrepTextSearch({
  options,
  rootPath,
  resultRootPath,
  wslDistro,
  wslDistroForOutput,
  signal,
  onSpawn
}: {
  options: SearchOptions
  rootPath: string
  resultRootPath: string
  wslDistro?: string
  wslDistroForOutput?: string
  signal?: AbortSignal
  onSpawn: (child: ChildProcess) => () => void
}): Promise<SearchResult> {
  throwIfSignalAborted(signal)
  const maxResults = Math.max(
    1,
    Math.min(options.maxResults ?? DEFAULT_SEARCH_MAX_RESULTS, DEFAULT_SEARCH_MAX_RESULTS)
  )
  const folder = await checkIncludedFolder(rootPath, options.includePattern, signal)
  throwIfSignalAborted(signal)
  return new Promise<SearchResult>((resolvePromise, rejectPromise) => {
    const rgArgs = folder
      ? buildRgArgs(options.query, folder, { ...options, includePattern: undefined })
      : buildRgArgs(options.query, '.', options)

    const acc = createAccumulator()
    const lines = new SearchSubprocessLineAccumulator(undefined, 'discard')
    // rg routed through wsl.exe runs on Linux and reports Linux errno values.
    const diagnostics = new RipgrepSearchDiagnostics(
      process.platform === 'win32' && !wslDistroForOutput
        ? WINDOWS_UNOPENABLE_PATH_OS_ERRORS
        : POSIX_UNOPENABLE_PATH_OS_ERRORS
    )
    let resolved = false
    let processErrorObserved = false
    let unavailableExitObserved = false
    let child: ChildProcess | null = null
    let killTimeout: ReturnType<typeof setTimeout> | undefined
    let releaseChild: (() => void) | undefined

    const transformAbsPath = wslDistroForOutput
      ? (path: string): string | null =>
          path.includes('\\')
            ? null
            : path.startsWith('/')
              ? toWindowsWslPath(path, wslDistroForOutput)
              : path
      : undefined

    const finish = (result: SearchResult | PromiseLike<SearchResult>): void => {
      if (resolved) {
        return
      }
      resolved = true
      releaseChild?.()
      lines.clear()
      clearTimeout(killTimeout)
      signal?.removeEventListener('abort', onAbort)
      // Kill is advisory; detach closures so ignored cancellation cannot retain old scans.
      child?.stdout?.off('data', handleStdoutData)
      child?.stderr?.off('data', handleStderrData)
      child?.off('error', handleError)
      child?.off('close', handleClose)
      if (child) {
        absorbPendingRipgrepSpawnError(child, {
          errorObserved: processErrorObserved,
          unavailableExitObserved
        })
      }
      resolvePromise(result)
    }
    const onAbort = (): void => {
      finish(Promise.reject(abortSignalReason(signal!)))
      if (child) {
        stopBundledRipgrep(child, Boolean(wslDistroForOutput))
      }
    }
    const resolveOnce = (code = 0, signal: NodeJS.Signals | null = null): void => {
      const error = diagnostics.failure(code, signal, acc)
      finish(error ? Promise.reject(error) : finalize(acc))
    }
    const rejectUnavailable = (): void => finish(Promise.reject(bundledRipgrepUnavailableError()))
    const processLine = (line: string): void => {
      ingestRgJsonLine(line, resultRootPath, acc, maxResults, transformAbsPath)
    }

    let nextChild: ReturnType<typeof spawnBundledRipgrep>
    try {
      nextChild = spawnBundledRipgrep(rgArgs, {
        cwd: rootPath,
        wslDistro,
        wslDistroForOutput,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      void classifySynchronousRipgrepSpawnFailure(error, rootPath).then(
        rejectPromise,
        rejectPromise
      )
      return
    }
    child = nextChild
    releaseChild = onSpawn(nextChild)

    const handleStdoutData = (chunk: string): void => {
      if (!lines.push(chunk, processLine)) {
        acc.truncated = true
      }
      if (acc.totalMatches >= maxResults) {
        acc.truncated = true
        child?.once('error', ignoreCompletedSearchTerminationError)
        resolveOnce()
        if (child) {
          stopBundledRipgrep(child, Boolean(wslDistroForOutput))
        }
      }
    }
    const handleStderrData = (chunk: Buffer): void => {
      diagnostics.append(chunk)
    }
    const handleError = (error: NodeJS.ErrnoException): void => {
      processErrorObserved = true
      // Resource pressure is transient, not evidence of a broken bundled install.
      if (isTransientRipgrepSpawnError(error)) {
        finish(Promise.reject(new Error(`rg could not start (${error.code}); try again`)))
        return
      }
      if (child && isRipgrepUnavailableExit(child, null, null)) {
        // Distinguish a missing workspace from a missing binary before close can settle.
        child.off('close', handleClose)
        void isRipgrepSpawnCwdUsable(rootPath)
          .catch(() => true)
          .then((usable) => {
            // A late rejected promise must not escape after close settles the search.
            if (resolved) {
              return
            }
            finish(
              Promise.reject(
                usable ? bundledRipgrepUnavailableError() : ripgrepMissingCwdError(rootPath)
              )
            )
          })
        return
      }
      finish(Promise.reject(error))
      if (child) {
        stopBundledRipgrep(child, Boolean(wslDistroForOutput))
      }
    }
    const handleClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      // Diagnose missing cwd before rg availability or users would be told to reinstall for moved workspaces.
      if (isRipgrepMissingCwdExit(code)) {
        finish(Promise.reject(ripgrepMissingCwdError(rootPath)))
        return
      }
      if (
        child &&
        isRipgrepUnavailableExit(child, code, signal, {
          classifyNativeLauncherExit: true
        })
      ) {
        unavailableExitObserved = true
        rejectUnavailable()
        return
      }
      const tail = !signal && (code === 0 || code === 1) ? lines.finish() : null
      if (tail !== null) {
        processLine(tail)
      }
      resolveOnce(code ?? -1, signal)
    }

    nextChild.stdout?.setEncoding('utf-8')
    nextChild.stdout?.on('data', handleStdoutData)
    nextChild.stderr?.on('data', handleStderrData)
    nextChild.once('error', handleError)
    nextChild.once('close', handleClose)

    // Cancelled mid-scan results must be marked incomplete.
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }
    killTimeout = setTimeout(() => {
      acc.truncated = true
      if (child) {
        stopBundledRipgrep(child, Boolean(wslDistroForOutput))
      }
      resolveOnce()
    }, SEARCH_TIMEOUT_MS)
  })
}
