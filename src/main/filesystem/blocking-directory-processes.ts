import { readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'

export type BlockingDirectoryProcess = {
  pid: number
  name: string
}

const LINUX_SCAN_BUDGET_MS = 400
const LINUX_MAX_PIDS_TO_SCAN = 2_000
const LINUX_SCAN_BATCH_SIZE = 64
const MACOS_LSOF_TIMEOUT_MS = 1_000
const MACOS_LSOF_MAX_OUTPUT_BYTES = 1024 * 1024
const MAX_MATCHES_TO_COLLECT = 6
const MAX_SHOWN_PROCESSES = 3
const MAX_PROCESS_NAME_LENGTH = 64
const PID_ENTRY_RE = /^[1-9]\d*$/

function normalizeDirectoryPrefix(path: string): string | null {
  const trimmed = path.replace(/\/+$/, '')
  return trimmed.length > 0 ? trimmed : null
}

function sanitizeProcessName(raw: string): string {
  // Collapse control characters so process names cannot inject newlines into error messages.
  const cleaned = raw
    .replace(/[\r\n\t\0]+/g, ' ')
    .trim()
    .slice(0, MAX_PROCESS_NAME_LENGTH)
  return cleaned || 'process'
}

function isCwdInsidePrefixes(rawCwd: string, prefixes: readonly string[]): boolean {
  const normalized = normalizeDirectoryPrefix(rawCwd.replace(/ \(deleted\)$/, ''))
  if (!normalized) {
    return false
  }
  for (const prefix of prefixes) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true
    }
  }
  return false
}

async function resolveTargetPrefixes(targetPath: string): Promise<string[]> {
  const prefixes: string[] = []
  const resolved = normalizeDirectoryPrefix(resolve(targetPath))
  if (resolved) {
    prefixes.push(resolved)
  }
  const canonical = await realpath(targetPath).catch(() => null)
  const normalizedCanonical = canonical ? normalizeDirectoryPrefix(canonical) : null
  if (normalizedCanonical && !prefixes.includes(normalizedCanonical)) {
    prefixes.push(normalizedCanonical)
  }
  return prefixes
}

async function readLinuxProcessName(pidEntry: string): Promise<string> {
  const exe = await readlink(`/proc/${pidEntry}/exe`).catch(() => null)
  if (exe) {
    const exeName = basename(exe.replace(/ \(deleted\)$/, ''))
    if (exeName) {
      return sanitizeProcessName(exeName)
    }
  }
  const cmdline = await readFile(`/proc/${pidEntry}/cmdline`, 'utf8').catch(() => '')
  const argv0 = cmdline.split('\0')[0]?.trim()
  if (argv0) {
    const cmdName = basename(argv0)
    if (cmdName) {
      return sanitizeProcessName(cmdName)
    }
  }
  const comm = await readFile(`/proc/${pidEntry}/comm`, 'utf8').catch(() => '')
  return sanitizeProcessName(comm)
}

async function inspectLinuxPidCwd(
  pidEntry: string,
  prefixes: readonly string[]
): Promise<BlockingDirectoryProcess | null> {
  const cwd = await readlink(`/proc/${pidEntry}/cwd`).catch(() => null)
  if (!cwd || !isCwdInsidePrefixes(cwd, prefixes)) {
    return null
  }
  return { pid: Number(pidEntry), name: await readLinuxProcessName(pidEntry) }
}

async function findBlockingProcessesLinux(
  prefixes: readonly string[],
  signal?: AbortSignal
): Promise<BlockingDirectoryProcess[]> {
  const entries = await readdir('/proc').catch(() => null)
  if (!entries || signal?.aborted) {
    return []
  }
  const selfPid = String(process.pid)
  // Scan newest PIDs first so long-lived hosts do not drop recently started dev servers past the cap.
  const pidEntries = entries
    .filter((entry) => entry !== selfPid && PID_ENTRY_RE.test(entry))
    .sort((a, b) => Number(b) - Number(a))
    .slice(0, LINUX_MAX_PIDS_TO_SCAN)
  const deadline = Date.now() + LINUX_SCAN_BUDGET_MS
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
    const results = await Promise.all(batch.map((pid) => inspectLinuxPidCwd(pid, prefixes)))
    for (const item of results) {
      if (item) {
        matches.push(item)
        if (matches.length >= MAX_MATCHES_TO_COLLECT) {
          return
        }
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
  const normalizedPrefixes = prefixes
    .map(normalizeDirectoryPrefix)
    .filter((prefix): prefix is string => prefix !== null)
  if (!stdout || normalizedPrefixes.length === 0) {
    return []
  }
  const matches: BlockingDirectoryProcess[] = []
  const seenPids = new Set<number>()
  let currentPid = 0
  let currentName = 'process'
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.length < 2) {
      continue
    }
    const tag = rawLine[0]
    const value = rawLine.slice(1)
    if (tag === 'p') {
      currentPid = PID_ENTRY_RE.test(value) ? Number(value) : 0
      currentName = 'process'
    } else if (tag === 'c') {
      currentName = sanitizeProcessName(value)
    } else if (
      tag === 'n' &&
      currentPid > 0 &&
      currentPid !== selfPid &&
      !seenPids.has(currentPid) &&
      isCwdInsidePrefixes(value, normalizedPrefixes)
    ) {
      seenPids.add(currentPid)
      matches.push({ pid: currentPid, name: currentName })
      if (matches.length >= MAX_MATCHES_TO_COLLECT) {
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
  if (signal?.aborted) {
    return []
  }
  const result = await runProcess({
    program: '/usr/sbin/lsof',
    args: [...LSOF_NONBLOCKING_ARGS, '+c', '0', '-a', '-d', 'cwd', '-F', 'pcn'],
    env: psLocaleEnvironment(),
    timeoutMs: MACOS_LSOF_TIMEOUT_MS,
    maxOutputBytes: MACOS_LSOF_MAX_OUTPUT_BYTES,
    signal
  }).catch(() => null)
  if (!result || result.timedOut || signal?.aborted || !result.stdout) {
    return []
  }
  return parseLsofCwdOutput(result.stdout, prefixes, process.pid)
}

/**
 * Bounded, failure-only lookup for external processes whose cwd is inside `targetPath`.
 * Never throws; returns an empty list on Windows, permissions errors, or timeouts.
 */
export async function findBlockingDirectoryProcesses(
  targetPath: string,
  options: { signal?: AbortSignal } = {}
): Promise<BlockingDirectoryProcess[]> {
  if (options.signal?.aborted || (process.platform !== 'linux' && process.platform !== 'darwin')) {
    return []
  }
  const prefixes = await resolveTargetPrefixes(targetPath)
  if (prefixes.length === 0) {
    return []
  }
  return process.platform === 'linux'
    ? findBlockingProcessesLinux(prefixes, options.signal)
    : findBlockingProcessesMac(prefixes, options.signal)
}

export function formatBlockingDirectoryProcesses(
  processes: readonly BlockingDirectoryProcess[]
): string | undefined {
  if (processes.length === 0) {
    return undefined
  }
  const shown = processes.slice(0, MAX_SHOWN_PROCESSES)
  const labels = shown.map((proc) => `${proc.name} (pid ${proc.pid})`)
  const extra = processes.length - shown.length
  return extra > 0 ? `${labels.join(', ')}, and ${extra} more` : labels.join(', ')
}
