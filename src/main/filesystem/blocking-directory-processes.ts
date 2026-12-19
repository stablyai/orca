import { readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { unescapeLsofName } from '../../shared/process-observation/lsof-name-unescape'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'

export type BlockingDirectoryProcess = { pid: number; name: string }

const LINUX_SCAN_BUDGET_MS = 400
const REALPATH_BUDGET_MS = 150
const LINUX_MAX_PIDS_TO_SCAN = 2_000
const LINUX_SCAN_BATCH_SIZE = 64
const MACOS_LSOF_TIMEOUT_MS = 1_000
const MACOS_LSOF_MAX_OUTPUT_BYTES = 1024 * 1024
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
      isCwdInsidePrefixes(unescapeLsofName(value), normalized)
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

/** Failure-only, deadline-bounded lookup for external processes whose cwd is inside `targetPath`. */
export async function findBlockingDirectoryProcesses(
  targetPath: string,
  options: { signal?: AbortSignal } = {}
): Promise<BlockingDirectoryProcess[]> {
  if (options.signal?.aborted || (process.platform !== 'linux' && process.platform !== 'darwin')) {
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
