import { readdir, readlink, realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'

const LSOF_TIMEOUT_MS = 15_000
const LSOF_MAX_OUTPUT_BYTES = 32 * 1024 * 1024
const PROC_BATCH = 64
const PID = /^[1-9]\d*$/

function inside(cwd: string, prefixes: readonly string[]): boolean {
  const path = cwd.replace(/ \(deleted\)$/, '').replace(/\/+$/, '')
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/** Every pid in `lsof -F pcn` output whose cwd is a prefix or inside one; unlike the diagnostic reader, never capped. */
export function parseLsofCwdHolders(stdout: string, prefixes: readonly string[]): number[] {
  const pids = new Set<number>()
  let pid = 0
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('p')) {
      pid = PID.test(line.slice(1)) ? Number(line.slice(1)) : 0
    } else if (line.startsWith('n') && pid > 0 && inside(line.slice(1), prefixes)) {
      pids.add(pid)
    }
  }
  return [...pids]
}

async function macCwdHolders(prefixes: readonly string[]): Promise<number[]> {
  const result = await runProcess({
    program: '/usr/sbin/lsof',
    args: [...LSOF_NONBLOCKING_ARGS, '-a', '-d', 'cwd', '-F', 'pcn'],
    env: psLocaleEnvironment(),
    timeoutMs: LSOF_TIMEOUT_MS,
    maxOutputBytes: LSOF_MAX_OUTPUT_BYTES,
    killOnOutputLimit: true
  })
  // lsof exits 1 on any per-process error it hides with -w; only no answer at all is a failed scan.
  if (result.timedOut || result.outputTruncated || (result.code !== 0 && !result.stdout)) {
    throw new Error(
      `lsof ${result.timedOut ? 'timed out' : result.outputTruncated ? 'printed too much' : `exited with code ${result.code}`}`
    )
  }
  return parseLsofCwdHolders(result.stdout, prefixes)
}

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined

/** The process's working folder, or null when it has exited or belongs to another user. */
async function linuxCwd(pid: string): Promise<string | null> {
  try {
    return await readlink(`/proc/${pid}/cwd`)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ESRCH') {
      return null
    }
    // Why: another user's process (every root one) is unreadable and Orca could not end it either;
    // one of the user's own that cannot be read may hold the copy, so removal must not go ahead.
    const owner = await stat(`/proc/${pid}`).then(
      (stats) => stats.uid,
      (statError: unknown) => (errorCode(statError) === 'ENOENT' ? null : undefined)
    )
    if (owner === null || (owner !== undefined && owner !== process.getuid?.())) {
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
