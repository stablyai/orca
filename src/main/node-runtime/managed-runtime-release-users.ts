// Processes launched from a managed runtime release record their pid inside it, so reclaim
// skips releases a live terminal, chat or sign-in still runs, and records die with their process.

import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { relativePathInsideRoot } from '../../shared/file-access/cross-platform-path'
import { captureProcessTable } from '../../shared/process-observation/tables/process-table-ps-capture'
import { readWindowsProcessIdentityTableFresh } from '../windows/windows-process-table'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

const USERS_DIRECTORY = '.orca-users'
// ps reports start times to the second.
const START_TIME_SLACK_MS = 1_000

let runtimesRoot: string | null | undefined

// Every managed runtime keeps its releases in <profile data>/agent-runtimes/<runtime>/<release>.
function managedRuntimesRoot(): string | null {
  if (runtimesRoot === undefined) {
    try {
      runtimesRoot = join(getProfileUserDataPath(), 'agent-runtimes')
    } catch {
      // A process without Orca's app environment launches no managed release.
      runtimesRoot = null
    }
  }
  return runtimesRoot
}

function releaseFolderOf(root: string, path: string): string | null {
  if (!isAbsolute(path)) {
    return null
  }
  const [runtime, release] = relativePathInsideRoot(root, path)?.split(/[\\/]/) ?? []
  return runtime && release && !runtime.startsWith('.') && !release.startsWith('.')
    ? join(root, runtime, release)
    : null
}

/** Record `pid` as running from each release that holds one of `paths`; it holds them until it exits. */
export async function noteRuntimeReleaseUser(
  paths: readonly (string | undefined)[],
  pid: number | null | undefined
): Promise<void> {
  const root = managedRuntimesRoot()
  if (!pid || !root) {
    return
  }
  const folders = new Set(
    paths.flatMap((path) => {
      const folder = path ? releaseFolderOf(root, path) : null
      return folder ? [folder] : []
    })
  )
  await Promise.all(
    [...folders].map((folder) =>
      recordUser(folder, pid).catch((error: unknown) => {
        console.warn('[managed-runtime] release user not recorded:', error)
      })
    )
  )
}

/** A terminal holds the releases its program and the agent folders Orca gave its PATH came from. */
export function noteTerminalRuntimeReleaseUser(
  env: Record<string, string | undefined> | undefined,
  program: string | undefined,
  pid: number | null | undefined
): void {
  const folders = env?.ORCA_MANAGED_AGENT_PATH?.split(
    process.platform === 'win32' ? ';' : delimiter
  )
  void noteRuntimeReleaseUser([program, ...(folders ?? [])], pid)
}

async function recordUser(folder: string, pid: number): Promise<void> {
  const users = join(folder, USERS_DIRECTORY)
  // Non-recursive: a release reclaimed meanwhile must not reappear as an empty folder.
  await mkdir(users).catch((error: NodeJS.ErrnoException) =>
    error.code === 'EEXIST' ? undefined : Promise.reject(error)
  )
  // The time recorded tells a reused pid (a process started later) from the user.
  await writeFile(join(users, String(pid)), String(Date.now()))
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

/** Start times of `pids` in ms; a pid missing from the map has exited, and null means unknown. */
async function processStartTimes(pids: number[]): Promise<Map<number, number> | null> {
  if (process.platform === 'win32') {
    const wanted = new Set(pids)
    const rows = await readWindowsProcessIdentityTableFresh().catch(() => null)
    const times = new Map<number, number>()
    for (const row of rows ?? []) {
      if (wanted.has(row.pid)) {
        if (row.creationTimeMs === undefined) {
          return null
        }
        times.set(row.pid, row.creationTimeMs)
      }
    }
    return rows ? times : null
  }
  try {
    const table = await captureProcessTable(['-o', 'pid=,lstart=', '-p', pids.join(',')])
    const times = new Map<number, number>()
    for (const line of table.split('\n')) {
      const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
      const started = match ? Date.parse(match[2]) : Number.NaN
      if (match && Number.isFinite(started)) {
        times.set(Number(match[1]), started)
      }
    }
    return times
  } catch {
    return null
  }
}

/**
 * Whether a live process recorded itself in `folder`; drops records of processes that exited.
 * `identity` also drops records whose pid now names a process started after the record.
 */
export async function runtimeReleaseInUse(
  folder: string,
  { identity }: { identity: boolean }
): Promise<boolean> {
  const users = join(folder, USERS_DIRECTORY)
  const names = await readdir(users).catch(() => [])
  const live: { pid: number; recordedAt: number }[] = []
  const drop = (name: string) => unlink(join(users, name)).catch(() => undefined)
  for (const name of names) {
    const pid = Number(name)
    if (Number.isSafeInteger(pid) && pid > 0 && processExists(pid)) {
      const recordedAt = Number(await readFile(join(users, name), 'utf8').catch(() => ''))
      live.push({ pid, recordedAt: Number.isFinite(recordedAt) ? recordedAt : 0 })
    } else {
      await drop(name)
    }
  }
  if (!identity || live.length === 0) {
    return live.length > 0
  }
  const started = await processStartTimes(live.map(({ pid }) => pid))
  if (started === null) {
    // Unknown identity keeps the release; removing one in use loses the user's agent.
    return true
  }
  let inUse = false
  for (const { pid, recordedAt } of live) {
    const startedAt = started.get(pid)
    if (
      startedAt !== undefined &&
      (recordedAt === 0 || startedAt <= recordedAt + START_TIME_SLACK_MS)
    ) {
      inUse = true
    } else {
      await drop(String(pid))
    }
  }
  return inUse
}
