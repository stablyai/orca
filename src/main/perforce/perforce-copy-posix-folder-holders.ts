import { readdir, readlink, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'

const LSOF_TIMEOUT_MS = 15_000
const LSOF_MAX_OUTPUT_BYTES = 32 * 1024 * 1024
const PROC_BATCH = 64
const PID = /^[1-9]\d*$/
// Apple's lsof names a cwd it could not read in place of the path: "cwd|rtd info error: <strerror>".
const CWD_INFO_ERROR = /^cwd\|rtd info error: (.*)$/
// With warnings on, lsof names a process it skipped for any reason but EPERM or ESRCH; it still exits 0.
const PID_INFO_ERROR = /^\S+: PID (\d+) information error: (.*)$/m
const KERNEL_HIDDEN = new Set(['Operation not permitted', 'Permission denied'])

function inside(cwd: string, prefixes: readonly string[]): boolean {
  const path = cwd.replace(/ \(deleted\)$/, '').replace(/\/+$/, '')
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * Every pid in `lsof -F pcn` output whose cwd is a prefix or inside one; unlike the diagnostic reader, never capped.
 * Throws when lsof skipped a process or could not read its cwd for a reason other than the kernel hiding it.
 */
export function parseLsofCwdHolders(
  { stdout, stderr }: { stdout: string; stderr: string },
  prefixes: readonly string[]
): number[] {
  const skipped = PID_INFO_ERROR.exec(stderr)
  if (skipped) {
    throw new Error(`could not inspect process ${skipped[1]} (${skipped[2].trim()})`)
  }
  const pids = new Set<number>()
  let pid = 0
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('p')) {
      pid = PID.test(line.slice(1)) ? Number(line.slice(1)) : 0
    } else if (line.startsWith('n') && pid > 0) {
      const unreadable = CWD_INFO_ERROR.exec(line.slice(1))?.[1]
      if (unreadable !== undefined && !KERNEL_HIDDEN.has(unreadable)) {
        throw new Error(`could not read the working folder of process ${pid} (${unreadable})`)
      }
      if (inside(line.slice(1), prefixes)) {
        pids.add(pid)
      }
    }
  }
  return [...pids]
}

async function macCwdHolders(prefixes: readonly string[]): Promise<number[]> {
  const result = await runProcess({
    program: '/usr/sbin/lsof',
    // Why +w and not the shared -w: -w also hides the only sign that a process was skipped.
    args: ['-b', '+w', '-a', '-d', 'cwd', '-F', 'pcn'],
    env: psLocaleEnvironment(),
    timeoutMs: LSOF_TIMEOUT_MS,
    maxOutputBytes: LSOF_MAX_OUTPUT_BYTES,
    killOnOutputLimit: true
  })
  const lastError = result.stderr.trim().split('\n').at(-1)
  // With nothing named to search for, Apple's lsof skips processes the kernel hides and still exits 0;
  // every exit 1 there follows an error on stderr.
  if (result.timedOut || result.outputTruncated || !result.stdout || result.code !== 0) {
    const why = result.timedOut
      ? 'timed out'
      : result.outputTruncated
        ? 'printed too much'
        : result.signal
          ? `stopped by ${result.signal}`
          : `exited with code ${result.code}${lastError ? `: ${lastError}` : ''}`
    throw new Error(`lsof ${why}`)
  }
  return parseLsofCwdHolders(result, prefixes)
}

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined

/** The process's working folder, or null when it has exited or the kernel will not show it. */
async function linuxCwd(pid: string): Promise<string | null> {
  try {
    return await readlink(`/proc/${pid}/cwd`)
  } catch (error) {
    const code = errorCode(error)
    // Why EACCES/EPERM pass: the kernel hides a cwd from readers it ranks below the process (other users, setuid
    // programs, even the user's own systemd --user); a shell or agent started in a copy stays readable.
    if (code === 'ENOENT' || code === 'ESRCH' || code === 'EACCES' || code === 'EPERM') {
      return null
    }
    throw new Error(`could not read the working folder of process ${pid} (${code})`)
  }
}

async function linuxCwdHolders(prefixes: readonly string[]): Promise<number[]> {
  // Why it may throw: without /proc nothing can be checked, and removal must not read that as "free".
  const pids = (await readdir('/proc')).filter((entry) => PID.test(entry))
  const found: number[] = []
  for (let i = 0; i < pids.length; i += PROC_BATCH) {
    const batch = pids.slice(i, i + PROC_BATCH)
    const cwds = await Promise.all(batch.map(linuxCwd))
    cwds.forEach((cwd, index) => {
      if (cwd && inside(cwd, prefixes)) {
        found.push(Number(batch[index]))
      }
    })
  }
  return found
}

/**
 * Processes working in `root` on macOS or Linux (a shell or agent names no path on its command line),
 * each mapped to `root`. Unlike the failure-only diagnostic reader it checks every process and throws
 * when it cannot finish, since removal deletes the folder on its answer.
 */
export async function readPosixFolderHolders(root: string): Promise<Map<number, string>> {
  const resolved = resolve(root).replace(/\/+$/, '')
  const canonical = await realpath(root).catch(() => null)
  const prefixes = [...new Set([resolved, canonical?.replace(/\/+$/, '')])].filter(
    (prefix): prefix is string => Boolean(prefix)
  )
  const pids =
    process.platform === 'darwin' ? await macCwdHolders(prefixes) : await linuxCwdHolders(prefixes)
  return new Map(pids.filter((pid) => pid !== process.pid).map((pid) => [pid, root]))
}
