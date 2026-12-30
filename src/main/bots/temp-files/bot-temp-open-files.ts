// Async conservative open-file detection for bot home and temp roots on POSIX and Windows.
import { runProcess } from '@orca/process-host'
import { readdir, readlink, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'

const LSOF_TIMEOUT_MS = 5_000
const LSOF_MAX_BUFFER_BYTES = 4 * 1024 * 1024
const LINUX_PROC_BATCH_SIZE = 16
const LSOF_ACCESS_WARNING = /^lsof: WARNING: can't (?:opendir|stat)\((.+)\):/
const IGNORED_PROC_ERRNO = new Set(['ENOENT', 'EACCES', 'EPERM', 'ESRCH', 'ENOTDIR'])

export type OpenFilesProbeResult =
  | { status: 'ok'; openPaths: ReadonlySet<string>; resolvedRoot: string }
  | { status: 'unverified' }

export type BotTempOpenFileProbe = (
  rootDir: string,
  platform: NodeJS.Platform
) => Promise<OpenFilesProbeResult>

function normalizeOpenPath(targetPath: string, platform: NodeJS.Platform): string {
  const normalized = normalizeRuntimePathForComparison(targetPath)
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

async function resolveRootForProbe(
  rootDir: string,
  platform: NodeJS.Platform
): Promise<{ status: 'missing' | 'ok'; realRoot: string; normalizedRoot: string } | null> {
  try {
    const realRoot = await realpath(rootDir)
    return { status: 'ok', realRoot, normalizedRoot: normalizeOpenPath(realRoot, platform) }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return {
        status: 'missing',
        realRoot: resolve(rootDir),
        normalizedRoot: normalizeOpenPath(resolve(rootDir), platform)
      }
    }
    return null
  }
}

async function probeMacOsOpenFiles(
  realRoot: string,
  normalizedRoot: string
): Promise<OpenFilesProbeResult> {
  let result: Awaited<ReturnType<typeof runProcess>>
  try {
    result = await runProcess({
      program: 'lsof',
      args: ['-nP', '-Fn', '+D', realRoot],
      timeoutMs: LSOF_TIMEOUT_MS,
      maxOutputBytes: LSOF_MAX_BUFFER_BYTES
    })
  } catch {
    return { status: 'unverified' }
  }
  if (
    result.timedOut ||
    result.signal !== null ||
    result.outputTruncated ||
    (result.code !== 0 && result.code !== 1)
  ) {
    return { status: 'unverified' }
  }
  const openPaths = new Set<string>()
  const childPrefix = `${normalizedRoot}/`
  for (const rawLine of result.stdout.split(/\r?\n/)) {
    if (!rawLine.startsWith('n')) {
      continue
    }
    const candidate = normalizeOpenPath(rawLine.slice(1), 'darwin')
    if (candidate.startsWith(childPrefix)) {
      openPaths.add(candidate)
    }
  }
  for (const rawLine of result.stderr.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    const match = LSOF_ACCESS_WARNING.exec(line)
    if (!match?.[1]) {
      return { status: 'unverified' }
    }
    const blockedPath = normalizeOpenPath(match[1], 'darwin')
    if (!blockedPath.startsWith(childPrefix)) {
      return { status: 'unverified' }
    }
    openPaths.add(blockedPath)
  }
  return { status: 'ok', openPaths, resolvedRoot: normalizedRoot }
}

async function scanLinuxPid(
  pid: string,
  childPrefix: string,
  openPaths: Set<string>
): Promise<boolean> {
  const fdDir = `/proc/${pid}/fd`
  let fds: string[]
  try {
    fds = await readdir(fdDir)
  } catch (error) {
    if (IGNORED_PROC_ERRNO.has(errnoCodeOrUnknown(error))) {
      return false
    }
    return false
  }
  const cwdTarget = await readlink(`/proc/${pid}/cwd`).catch(() => null)
  if (cwdTarget) {
    const normalizedCwd = normalizeOpenPath(cwdTarget, 'linux')
    if (normalizedCwd.startsWith(childPrefix)) {
      openPaths.add(normalizedCwd)
    }
  }
  for (const fd of fds) {
    const target = await readlink(join(fdDir, fd)).catch(() => null)
    if (!target) {
      continue
    }
    const normalized = normalizeOpenPath(target, 'linux')
    if (normalized.startsWith(childPrefix)) {
      openPaths.add(normalized)
    }
  }
  return true
}

async function probeLinuxOpenFiles(normalizedRoot: string): Promise<OpenFilesProbeResult> {
  let procEntries: string[]
  try {
    procEntries = await readdir('/proc')
  } catch {
    return { status: 'unverified' }
  }
  const pids = procEntries.filter((entry) => /^\d+$/.test(entry))
  const openPaths = new Set<string>()
  const childPrefix = `${normalizedRoot}/`
  let readablePids = 0
  for (let i = 0; i < pids.length; i += LINUX_PROC_BATCH_SIZE) {
    const batch = pids.slice(i, i + LINUX_PROC_BATCH_SIZE)
    const results = await Promise.all(batch.map((pid) => scanLinuxPid(pid, childPrefix, openPaths)))
    for (const readable of results) {
      if (readable) {
        readablePids += 1
      }
    }
    await yieldToEventLoop()
  }
  if (readablePids === 0) {
    return { status: 'unverified' }
  }
  return { status: 'ok', openPaths, resolvedRoot: normalizedRoot }
}

/** Conservatively detects open files under `rootDir` without blocking the event loop. */
export async function probeOpenFilesUnderRoot(
  rootDir: string,
  platform: NodeJS.Platform = process.platform
): Promise<OpenFilesProbeResult> {
  const root = await resolveRootForProbe(rootDir, platform)
  if (!root) {
    return { status: 'unverified' }
  }
  if (root.status === 'missing') {
    return { status: 'ok', openPaths: new Set(), resolvedRoot: root.normalizedRoot }
  }
  if (platform === 'darwin') {
    return probeMacOsOpenFiles(root.realRoot, root.normalizedRoot)
  }
  if (platform === 'linux') {
    return probeLinuxOpenFiles(root.normalizedRoot)
  }
  if (platform === 'win32') {
    return { status: 'ok', openPaths: new Set(), resolvedRoot: root.normalizedRoot }
  }
  return { status: 'unverified' }
}

/** Returns true when `entryName` (or any descendant) is open, or when safety could not be verified. */
export function isEntryOpenInProbe(
  entryName: string,
  probe: OpenFilesProbeResult,
  platform: NodeJS.Platform
): boolean {
  if (probe.status !== 'ok') {
    return true
  }
  if (probe.openPaths.size === 0) {
    return false
  }
  const normalizedEntry = platform === 'win32' ? entryName.toLowerCase() : entryName
  const target = `${probe.resolvedRoot}/${normalizedEntry}`
  const targetPrefix = `${target}/`
  for (const openPath of probe.openPaths) {
    if (openPath === target || openPath.startsWith(targetPrefix)) {
      return true
    }
  }
  return false
}
