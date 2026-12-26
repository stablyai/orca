import { readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { basename, resolve, win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '#shared/file-access/windows-path-access'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { loadWindowsSecurityAsync } from '#shared/secure-storage/windows-security-addon'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { readdirWithFileTypes } from './asar-transparent-fs'

export type BlockingDirectoryProcess = { pid: number; name: string }

const LINUX_SCAN_BUDGET_MS = 400
const REALPATH_BUDGET_MS = 150
const LINUX_MAX_PIDS_TO_SCAN = 2_000
const LINUX_SCAN_BATCH_SIZE = 64
const MACOS_LSOF_TIMEOUT_MS = 1_000
const MACOS_LSOF_MAX_OUTPUT_BYTES = 1024 * 1024
const WINDOWS_SCAN_BUDGET_MS = 1_000
const WINDOWS_MAX_DIRS_TO_SCAN = 256
const WINDOWS_MAX_FILES_TO_SCAN = 256
const WINDOWS_QUERY_BATCH_SIZE = 64
const WINDOWS_MAX_HINT_ANCESTORS = 8
const MAX_MATCHES_TO_COLLECT = 6
const MAX_SHOWN_PROCESSES = 3
const PID_ENTRY_RE = /^[1-9]\d*$/

const normalizePrefix = (path: string): string | null => path.replace(/\/+$/, '') || null
const sanitizeName = (raw: string): string =>
  sliceAtCodeUnitLimit(raw.replace(/[\r\n\t\0]+/g, ' ').trim(), 64) || 'process'

function isCwdInsidePrefixes(rawCwd: string, prefixes: readonly string[]): boolean {
  const normalized = normalizePrefix(rawCwd.replace(/ \(deleted\)$/, ''))
  return Boolean(
    normalized &&
    prefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
  )
}

function withDeadline<T>(
  promise: Promise<T>,
  deadline: number,
  fallback: T,
  signal?: AbortSignal
): Promise<T> {
  const remaining = deadline - Date.now()
  if (remaining <= 0 || signal?.aborted) {
    void promise.catch(() => {})
    return Promise.resolve(fallback)
  }
  return new Promise<T>((resolveResult) => {
    let settled = false
    const done = (value: T): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolveResult(value)
    }
    const onAbort = (): void => done(fallback)
    const timer = setTimeout(onAbort, remaining)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    void promise.then(done, onAbort)
  })
}

async function resolveTargetPrefixes(
  targetPath: string,
  deadline: number,
  signal?: AbortSignal
): Promise<string[]> {
  const resolved = normalizePrefix(resolve(targetPath))
  const canonical = await withDeadline(
    realpath(targetPath).catch(() => null),
    Math.min(deadline, Date.now() + REALPATH_BUDGET_MS),
    null,
    signal
  )
  const normalizedCanonical = canonical ? normalizePrefix(canonical) : null
  return [...new Set([resolved, normalizedCanonical].filter((p): p is string => p !== null))]
}

async function readLinuxProcessName(pidEntry: string): Promise<string> {
  const exe = await readlink(`/proc/${pidEntry}/exe`).catch(() => null)
  const exeName = exe ? basename(exe.replace(/ \(deleted\)$/, '')) : ''
  if (exeName) {
    return sanitizeName(exeName)
  }
  const argv0 = (await readFile(`/proc/${pidEntry}/cmdline`, 'utf8').catch(() => ''))
    .split('\0')[0]
    ?.trim()
  const cmdName = argv0 ? basename(argv0) : ''
  return sanitizeName(cmdName || (await readFile(`/proc/${pidEntry}/comm`, 'utf8').catch(() => '')))
}

async function inspectLinuxPidCwd(
  pidEntry: string,
  prefixes: readonly string[]
): Promise<BlockingDirectoryProcess | null> {
  const cwd = await readlink(`/proc/${pidEntry}/cwd`).catch(() => null)
  return cwd && isCwdInsidePrefixes(cwd, prefixes)
    ? { pid: Number(pidEntry), name: await readLinuxProcessName(pidEntry) }
    : null
}

async function findBlockingProcessesLinux(
  prefixes: readonly string[],
  deadline: number,
  signal?: AbortSignal
): Promise<BlockingDirectoryProcess[]> {
  const entries = await withDeadline(
    readdir('/proc').catch(() => null),
    deadline,
    null,
    signal
  )
  if (!entries || signal?.aborted) {
    return []
  }
  const selfPid = String(process.pid)
  // Scan newest PIDs first so long-lived hosts do not drop recently started dev servers past the cap.
  const pidEntries = entries
    .filter((entry) => entry !== selfPid && PID_ENTRY_RE.test(entry))
    .sort((a, b) => Number(b) - Number(a))
    .slice(0, LINUX_MAX_PIDS_TO_SCAN)
  const matches: BlockingDirectoryProcess[] = []

  const scanBatch = async (offset: number): Promise<void> => {
    if (
      offset >= pidEntries.length ||
      matches.length >= MAX_MATCHES_TO_COLLECT ||
      signal?.aborted ||
      Date.now() >= deadline
    ) {
      return
    }
    const batch = pidEntries.slice(offset, offset + LINUX_SCAN_BATCH_SIZE)
    const results = await withDeadline(
      Promise.all(batch.map((pid) => inspectLinuxPidCwd(pid, prefixes))),
      deadline,
      null,
      signal
    )
    if (!results) {
      return
    }
    for (const item of results) {
      if (item && matches.push(item) >= MAX_MATCHES_TO_COLLECT) {
        return
      }
    }
    await scanBatch(offset + LINUX_SCAN_BATCH_SIZE)
  }

  await scanBatch(0)
  return matches
}

/** Parse `lsof -F pcn` output for processes whose cwd falls inside one of `prefixes`. */
export function parseLsofCwdOutput(
  stdout: string,
  prefixes: readonly string[],
  selfPid: number = process.pid
): BlockingDirectoryProcess[] {
  const normalized = prefixes.map(normalizePrefix).filter((p): p is string => p !== null)
  if (!stdout || normalized.length === 0) {
    return []
  }
  const matches: BlockingDirectoryProcess[] = []
  const seenPids = new Set<number>()
  let currentPid = 0
  let currentName = 'process'
  for (const rawLine of stdout.split(/\r?\n/)) {
    const tag = rawLine[0]
    const value = rawLine.slice(1)
    if (!value) {
      continue
    }
    if (tag === 'p') {
      currentPid = PID_ENTRY_RE.test(value) ? Number(value) : 0
      currentName = 'process'
    } else if (tag === 'c') {
      currentName = sanitizeName(value)
    } else if (
      tag === 'n' &&
      currentPid > 0 &&
      currentPid !== selfPid &&
      !seenPids.has(currentPid) &&
      isCwdInsidePrefixes(value, normalized)
    ) {
      seenPids.add(currentPid)
      if (matches.push({ pid: currentPid, name: currentName }) >= MAX_MATCHES_TO_COLLECT) {
        break
      }
    }
  }
  return matches
}

async function findBlockingProcessesMac(
  prefixes: readonly string[],
  signal?: AbortSignal
): Promise<BlockingDirectoryProcess[]> {
  const result = signal?.aborted
    ? null
    : await runProcess({
        program: '/usr/sbin/lsof',
        args: [...LSOF_NONBLOCKING_ARGS, '+c', '0', '-a', '-d', 'cwd', '-F', 'pcn'],
        env: psLocaleEnvironment(),
        timeoutMs: MACOS_LSOF_TIMEOUT_MS,
        maxOutputBytes: MACOS_LSOF_MAX_OUTPUT_BYTES,
        signal
      }).catch(() => null)
  return !result || result.timedOut || signal?.aborted || !result.stdout
    ? []
    : parseLsofCwdOutput(result.stdout, prefixes, process.pid)
}

function toWin32FsPath(targetPath: string): string {
  return isWindowsAbsolutePathLike(targetPath) && !isWslUncPath(targetPath)
    ? win32.toNamespacedPath(targetPath)
    : targetPath
}

function buildWindowsInitialQueryPaths(resolvedTarget: string, hintPath?: string): string[] {
  const paths = [resolvedTarget]
  if (!hintPath) {
    return paths
  }
  const normalizedTarget = resolvedTarget.toLowerCase()
  const seen = new Set<string>([normalizedTarget])
  let candidate = win32.resolve(stripWin32LongPathPrefix(hintPath))
  const rel = win32.relative(normalizedTarget, candidate.toLowerCase())
  if (!rel || rel.startsWith('..') || win32.isAbsolute(rel)) {
    return paths
  }
  for (let depth = 0; depth < WINDOWS_MAX_HINT_ANCESTORS; depth += 1) {
    const key = candidate.toLowerCase()
    if (seen.has(key)) {
      break
    }
    seen.add(key)
    paths.push(candidate)
    const parent = win32.dirname(candidate)
    if (!parent || parent === candidate) {
      break
    }
    candidate = parent
  }
  return paths
}

function appendWindowsMatches(
  raw: readonly { pid: number; name: string }[],
  selfPid: number,
  seenPids: Set<number>,
  matches: BlockingDirectoryProcess[]
): boolean {
  for (const item of raw) {
    if (
      !Number.isInteger(item.pid) ||
      item.pid <= 0 ||
      item.pid === selfPid ||
      seenPids.has(item.pid)
    ) {
      continue
    }
    seenPids.add(item.pid)
    if (matches.push({ pid: item.pid, name: sanitizeName(item.name) }) >= MAX_MATCHES_TO_COLLECT) {
      break
    }
  }
  return matches.length > 0
}

async function findBlockingProcessesWindows(
  targetPath: string,
  deadline: number,
  options: { signal?: AbortSignal; hintPath?: string }
): Promise<BlockingDirectoryProcess[]> {
  if (options.signal?.aborted || Date.now() >= deadline) {
    return []
  }
  const loaded = await withDeadline(loadWindowsSecurityAsync(), deadline, null, options.signal)
  if (!loaded || 'error' in loaded || !loaded.addon.hasNativeExport('processesUsingPathsAsync')) {
    return []
  }
  const resolvedTarget = win32.resolve(stripWin32LongPathPrefix(targetPath))
  const matches: BlockingDirectoryProcess[] = []
  const seenPids = new Set<number>()
  const queryBatch = async (paths: readonly string[]): Promise<boolean> => {
    if (paths.length === 0 || options.signal?.aborted || Date.now() >= deadline) {
      return matches.length > 0
    }
    const raw = await withDeadline(
      loaded.addon.processesUsingPathsAsync(paths).catch(() => []),
      deadline,
      [],
      options.signal
    )
    return appendWindowsMatches(raw, process.pid, seenPids, matches)
  }

  // O(1) fast path covers root CWD locks and specific failing file/directory paths without walking disk.
  if (await queryBatch(buildWindowsInitialQueryPaths(resolvedTarget, options.hintPath))) {
    return matches
  }

  // Bounded BFS fallback locates locks on subdirectories or files when an atomic root rename fails.
  const queue = [resolvedTarget]
  let queueIndex = 0
  let scannedDirs = 0
  const pendingDirs: string[] = []
  const pendingFiles: string[] = []
  while (queueIndex < queue.length && !options.signal?.aborted && Date.now() < deadline) {
    const dir = queue[queueIndex]!
    queueIndex += 1
    const entries = await withDeadline(
      readdirWithFileTypes(toWin32FsPath(dir)).catch(() => null),
      deadline,
      null,
      options.signal
    )
    if (!entries) {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue
      }
      const entryPath = win32.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (scannedDirs >= WINDOWS_MAX_DIRS_TO_SCAN) {
          continue
        }
        scannedDirs += 1
        queue.push(entryPath)
        pendingDirs.push(entryPath)
        if (
          pendingDirs.length >= WINDOWS_QUERY_BATCH_SIZE &&
          (await queryBatch(pendingDirs.splice(0, WINDOWS_QUERY_BATCH_SIZE)))
        ) {
          return matches
        }
      } else if (entry.isFile() && pendingFiles.length < WINDOWS_MAX_FILES_TO_SCAN) {
        pendingFiles.push(entryPath)
      }
    }
  }
  if (pendingDirs.length > 0 && (await queryBatch(pendingDirs))) {
    return matches
  }
  for (
    let offset = 0;
    offset < pendingFiles.length && !options.signal?.aborted && Date.now() < deadline;
    offset += WINDOWS_QUERY_BATCH_SIZE
  ) {
    if (await queryBatch(pendingFiles.slice(offset, offset + WINDOWS_QUERY_BATCH_SIZE))) {
      return matches
    }
  }
  return matches
}

/** Failure-only, deadline-bounded lookup for external processes holding or running inside `targetPath`. */
export async function findBlockingDirectoryProcesses(
  targetPath: string,
  options: { signal?: AbortSignal; hintPath?: string } = {}
): Promise<BlockingDirectoryProcess[]> {
  if (options.signal?.aborted) {
    return []
  }
  if (process.platform === 'win32') {
    return findBlockingProcessesWindows(targetPath, Date.now() + WINDOWS_SCAN_BUDGET_MS, options)
  }
  if (process.platform !== 'linux' && process.platform !== 'darwin') {
    return []
  }
  const deadline =
    Date.now() + (process.platform === 'linux' ? LINUX_SCAN_BUDGET_MS : MACOS_LSOF_TIMEOUT_MS)
  const prefixes = await resolveTargetPrefixes(targetPath, deadline, options.signal)
  if (prefixes.length === 0) {
    return []
  }
  return process.platform === 'linux'
    ? findBlockingProcessesLinux(prefixes, deadline, options.signal)
    : findBlockingProcessesMac(prefixes, options.signal)
}

export function formatBlockingDirectoryProcesses(
  processes: readonly BlockingDirectoryProcess[]
): string | undefined {
  if (processes.length === 0) {
    return undefined
  }
  const labels = processes.slice(0, MAX_SHOWN_PROCESSES).map((p) => `${p.name} (pid ${p.pid})`)
  const extra = processes.length - labels.length
  return extra > 0 ? `${labels.join(', ')}, and ${extra} more` : labels.join(', ')
}
