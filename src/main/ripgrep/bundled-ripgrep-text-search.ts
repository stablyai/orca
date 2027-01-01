import type { ChildProcess } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { SearchOptions, SearchResult } from '../../shared/file-search/code-search-types'
import { RipgrepSearchDiagnostics } from '#shared/file-search/ripgrep-search-diagnostics'
import { SearchSubprocessLineAccumulator } from '../../shared/process-streams/search-subprocess-lines'
import {
  throwIfSignalAborted,
  abortSignalReason,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import {
  buildRgArgs,
  createAccumulator,
  DEFAULT_SEARCH_MAX_RESULTS,
  finalize,
  ingestRgJsonLine,
  SEARCH_TIMEOUT_MS,
  type SearchOptionsLike
} from '../../shared/file-search/text-search'
import {
  fileExtensionIncludes,
  normalizeRootSearchInclude,
  singleIncludeFolderSegments,
  unicodeSearchSpellings
} from '#shared/file-search/text-search-glob-patterns'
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
import { nestedWorktreesToSkip } from './nested-worktree-prefixes'
import { stopBundledRipgrep } from './bundled-ripgrep-stop'

// NTFS permits POSIX-created names/types Windows rg cannot open (1/2/1920); skip them without truncating the search.
const WINDOWS_UNOPENABLE_PATH_OS_ERRORS: ReadonlySet<number> = new Set([1, 2, 1920])
// EPERM (macOS privacy-protected folders), ENOENT (deleted mid-scan), EACCES (unreadable files).
const POSIX_UNOPENABLE_PATH_OS_ERRORS: ReadonlySet<number> = new Set([1, 2, 13])

function ignoreCompletedSearchTerminationError(): void {}

const FOLDER_CHECK_TIMEOUT_MS = 2_000

async function realIncludeFolders(
  rootPath: string,
  segments: string[],
  allSpellings: boolean
): Promise<string[]> {
  // WSL refuses file access to its drive mounts over UNC; their drive path opens the same folder.
  const fsRoot = windowsFsPath(rootPath)
  const realRoot = await realpath(fsRoot)
  const targets: string[] = []
  for (const path of unicodeSearchSpellings(segments.join('/'), 'folder')) {
    if ((await realFolderUnderRoot(fsRoot, realRoot, path.split('/'))) === 'real') {
      targets.push(`./${path}`)
      if (!allSpellings) {
        break
      }
    }
  }
  if (targets.length < 2) {
    return targets
  }
  // A glob matches both spellings, but some filesystems open the same directory for both.
  const distinct = new Map<string, string>()
  for (const target of targets) {
    const entry = await lstat(join(fsRoot, target), { bigint: true })
    if (!entry.isDirectory() || entry.ino === 0n) {
      return []
    }
    const key = `${entry.dev}:${entry.ino}`
    if (!distinct.has(key)) {
      distinct.set(key, target)
    }
  }
  return [...distinct.values()]
}

type BundledTextSearch = {
  options: SearchOptions & SearchOptionsLike
  rootPath: string
  resultRootPath: string
  wslDistro?: string
  wslDistroForOutput?: string
  signal?: AbortSignal
  onSpawn: (child: ChildProcess) => () => void
}

// Every pass shares one deadline, because callers stop waiting at SEARCH_TIMEOUT_MS.
type TimedTextSearch = BundledTextSearch & { deadline: number }

function isFinal(result: SearchResult, { deadline }: TimedTextSearch): boolean {
  return result.totalMatches > 0 || performance.now() >= deadline
}

export async function runBundledRipgrepTextSearch(
  request: BundledTextSearch
): Promise<SearchResult> {
  const search = {
    ...request,
    deadline: performance.now() + SEARCH_TIMEOUT_MS,
    options: {
      ...request.options,
      includePattern: normalizeRootSearchInclude(request.options.includePattern)
    }
  }
  throwIfSignalAborted(search.signal)
  const excludePathPrefixes = await waitForPromiseWithSignal(
    nestedWorktreesToSkip(search),
    search.signal
  )
  if (excludePathPrefixes.length > 0) {
    const options = { ...search.options, excludePathPrefixes }
    const result = await searchWithInclude({ ...search, options })
    // The worktrees may hold the only content, as when the root is a bare repository's folder.
    if (isFinal(result, search)) {
      return result
    }
  }
  return searchWithInclude(search)
}

async function searchWithInclude(search: TimedTextSearch): Promise<SearchResult> {
  const { options, rootPath, signal } = search
  throwIfSignalAborted(signal)
  const includePattern = options.includePattern ?? ''
  const byExtension = options.includeSkipsIgnored ? fileExtensionIncludes(includePattern) : null
  const folder = byExtension?.folder ?? singleIncludeFolderSegments(includePattern)
  // rg lets an include glob override .gitignore. Path and type filters respect it, but an explicit path would follow a link.
  const targets = folder
    ? await waitForPromiseWithSignal(
        withTimeout(
          realIncludeFolders(rootPath, folder, byExtension !== null),
          FOLDER_CHECK_TIMEOUT_MS,
          []
        ),
        signal
      )
    : byExtension
      ? ['.']
      : []
  throwIfSignalAborted(signal)
  if (targets.length) {
    const result = await runRipgrepProcess(search, targets, {
      ...options,
      includePattern: byExtension?.negations,
      includeNameGlobs: byExtension?.nameGlobs
    })
    // Find in Folder writes `/**`; a typed path still finds git-ignored files when nothing else matches.
    if (isFinal(result, search) || (!byExtension && includePattern.trim().endsWith('/**'))) {
      return result
    }
  }
  return runRipgrepProcess(search, ['.'], options)
}

function runRipgrepProcess(
  {
    options,
    rootPath,
    resultRootPath,
    wslDistro,
    wslDistroForOutput,
    signal,
    onSpawn,
    deadline
  }: TimedTextSearch,
  targets: readonly string[],
  argOptions: SearchOptionsLike
): Promise<SearchResult> {
  const maxResults = Math.max(
    1,
    Math.min(options.maxResults ?? DEFAULT_SEARCH_MAX_RESULTS, DEFAULT_SEARCH_MAX_RESULTS)
  )
  return new Promise<SearchResult>((resolvePromise, rejectPromise) => {
    const rgArgs = buildRgArgs(options.query, targets, { ...argOptions, maxResults })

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
    killTimeout = setTimeout(
      () => {
        acc.truncated = true
        if (child) {
          stopBundledRipgrep(child, Boolean(wslDistroForOutput))
        }
        resolveOnce()
      },
      Math.max(0, deadline - performance.now())
    )
  })
}
