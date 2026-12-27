import { open, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import {
  readLibprocProcessFilePath,
  readLibprocProcessArgv
} from '#shared/process-observation/darwin/libproc-addon'
import { runPsInProcess } from '#shared/process-observation/darwin/libproc-process-table'
import { LSOF_NONBLOCKING_ARGS } from '#shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '#shared/process-observation/tables/ps-locale-environment'
import { parseLinuxProcStatStartTime } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { parseDarwinExecutablePath } from '#shared/terminal/pty/native-process/shell-process-readiness'
import { readWindowsProcessCreationTime } from '../../windows/windows-process-table'

const FOREGROUND_INSPECT_TIMEOUT_MS = 3_000
const MAX_LINUX_CMDLINE_BYTES = 1024 * 1024

export function normalizeProcessStartToken(value: string | null | undefined): string {
  return value ? value.trim().replace(/\s+/g, ' ') : ''
}

export async function readProcessExecutablePath(
  pid: number,
  command: string,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'linux') {
    const target = await readlink(`/proc/${pid}/exe`).catch(() => null)
    return target && !target.endsWith(' (deleted)') ? target : null
  }
  if (platform === 'darwin') {
    const inProcess = await readLibprocProcessFilePath('executable', pid)
    if (inProcess !== undefined) {
      return inProcess
    }
    try {
      const result = await runProcess({
        program: '/usr/sbin/lsof',
        args: [...LSOF_NONBLOCKING_ARGS, '-a', '-p', String(pid), '-d', 'txt', '-Fn'],
        env: psLocaleEnvironment(),
        timeoutMs: FOREGROUND_INSPECT_TIMEOUT_MS
      })
      return !result.timedOut && result.code === 0 ? parseDarwinExecutablePath(result.stdout) : null
    } catch {
      return null
    }
  }
  if (platform === 'win32') {
    const rawTokens = tokenizeCommandLine(command)
    const tokens = rawTokens[0] === '&' ? rawTokens.slice(1) : rawTokens
    const first = tokens[0]
    return first && path.win32.isAbsolute(first) ? first : null
  }
  return null
}

export async function readProcessCwd(
  pid: number,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'linux') {
    return readlink(`/proc/${pid}/cwd`).catch(() => null)
  }
  if (platform === 'darwin') {
    return (await readLibprocProcessFilePath('cwd', pid)) ?? null
  }
  return null
}

export async function readProcessStartToken(
  pid: number,
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'linux') {
    const raw = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
    return raw ? parseLinuxProcStatStartTime(raw) : null
  }
  if (platform === 'darwin') {
    try {
      const env = psLocaleEnvironment()
      const args = ['-o', 'lstart=', '-p', String(pid)]
      const result =
        (await runPsInProcess(args, { env, timeoutMs: FOREGROUND_INSPECT_TIMEOUT_MS })) ??
        (await runProcess({ program: 'ps', args, env, timeoutMs: FOREGROUND_INSPECT_TIMEOUT_MS }))
      return !result.timedOut && result.code === 0
        ? normalizeProcessStartToken(result.stdout) || null
        : null
    } catch {
      return null
    }
  }
  if (platform === 'win32') {
    const creationTimeMs = readWindowsProcessCreationTime(pid)
    return creationTimeMs === null ? null : String(creationTimeMs)
  }
  return null
}

async function readLinuxProcessArgv(pid: number): Promise<readonly string[] | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(`/proc/${pid}/cmdline`, 'r')
    const raw = Buffer.allocUnsafe(MAX_LINUX_CMDLINE_BYTES + 1)
    let total = 0
    for (;;) {
      const { bytesRead } = await handle.read(raw, total, raw.length - total, null)
      if (bytesRead === 0) {
        break
      }
      total += bytesRead
      if (total > MAX_LINUX_CMDLINE_BYTES) {
        return null
      }
    }
    if (total === 0 || raw[total - 1] !== 0) {
      return null
    }
    const end = total - 1
    const tokens: string[] = []
    let start = 0
    for (let index = 0; index < end; index += 1) {
      if (raw[index] === 0) {
        tokens.push(raw.subarray(start, index).toString('utf8'))
        start = index + 1
      }
    }
    tokens.push(raw.subarray(start, end).toString('utf8'))
    return tokens[0] ? tokens : null
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Exact NUL-delimited OS argv for one POSIX process; null when unavailable or imprecise. */
export async function readProcessArgv(
  pid: number,
  platform: NodeJS.Platform
): Promise<readonly string[] | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  if (platform === 'linux') {
    return readLinuxProcessArgv(pid)
  }
  if (platform === 'darwin') {
    const argv = await readLibprocProcessArgv(pid)
    return argv && argv[0] ? argv : null
  }
  return null
}

export function splitForegroundCommandTokens(command: string, platform: NodeJS.Platform): string[] {
  const tokens = tokenizeCommandLine(command)
  return platform === 'win32' && tokens[0] === '&' ? tokens.slice(1) : tokens
}
