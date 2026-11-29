// Processes launched from a managed runtime release record their pid inside it, so reclaim
// skips releases a live terminal, chat or sign-in still runs, and records die with their process.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { parseLinuxProcStatStartTime } from '../../shared/process-observation/tables/process-table-snapshot-reader'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

export const RELEASE_USERS_DIRECTORY = '.orca-users'
// Written last when a release is published (managed-runtime-release.ts).
const RELEASE_RECEIPT = '.install-complete.json'
// Every runtime keeps releases in <data>/agent-runtimes/<runtime>/<release>; read from the path so
// processes without Orca's app environment (the terminal daemon) record too.
const RELEASE_FOLDER = /^(.*?[\\/]agent-runtimes[\\/][^\\/.][^\\/]*[\\/][^\\/.][^\\/]*)(?:[\\/]|$)/

/** Record `pid` as running from each release that holds one of `paths`; it holds them until it exits. */
export async function noteRuntimeReleaseUser(
  paths: readonly (string | undefined)[],
  pid: number | null | undefined
): Promise<void> {
  if (!pid) {
    return
  }
  const folders = new Set(
    paths.flatMap((path) => {
      const folder = path && isAbsolute(path) ? RELEASE_FOLDER.exec(path)?.[1] : undefined
      return folder ? [folder] : []
    })
  )
  await recordUsers([...folders], pid)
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

type ReleaseScan = { releases: string[]; recorded: Set<number> }
let releaseScan: Promise<ReleaseScan> | null = null
// Pids this process recorded, so a terminal spawned and reattached in one run isn't taken for an old one.
const recordedHere = new Set<number>()

// One read per app run: which releases exist, and which pids a recording build already recorded.
async function scanReleases(): Promise<ReleaseScan> {
  const root = join(getProfileUserDataPath(), 'agent-runtimes')
  const list = (path: string) => readdir(path).catch((): string[] => [])
  const runtimes = (await list(root)).filter((name) => !name.startsWith('.'))
  const releases = (
    await Promise.all(
      runtimes.map(async (runtime) =>
        (await list(join(root, runtime)))
          .filter((name) => !name.startsWith('.'))
          .map((name) => join(root, runtime, name))
      )
    )
  ).flat()
  const recorded = new Set(
    (await Promise.all(releases.map((folder) => list(join(folder, RELEASE_USERS_DIRECTORY)))))
      .flat()
      .map(Number)
  )
  return { releases, recorded }
}

/**
 * A terminal reattached with no record was opened by an Orca that didn't record, so its PATH is
 * unknown: it holds every release present now, once, until it exits.
 */
export async function noteReattachedTerminalRuntimeReleaseUser(
  pid: number | null | undefined
): Promise<void> {
  if (!pid) {
    return
  }
  releaseScan ??= scanReleases().catch(() => ({ releases: [], recorded: new Set<number>() }))
  const { releases, recorded } = await releaseScan
  if (recorded.has(pid) || recordedHere.has(pid)) {
    return
  }
  recorded.add(pid)
  await recordUsers(releases, pid)
}

async function recordUsers(folders: readonly string[], pid: number): Promise<void> {
  recordedHere.add(pid)
  await Promise.all(
    folders.map((folder) =>
      recordUser(folder, pid).catch((error: unknown) => {
        console.warn('[managed-runtime] release user not recorded:', error)
      })
    )
  )
}

/** Linux start ticks since boot: exact, and unmoved by wall-clock steps. */
export async function linuxProcessStartTicks(pid: number): Promise<string | null> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
  return stat === null ? null : parseLinuxProcStatStartTime(stat)
}

async function recordUser(folder: string, pid: number): Promise<void> {
  // Only a published release, never some other folder whose path happens to match.
  const receipt = await stat(join(folder, RELEASE_RECEIPT)).catch(() => null)
  if (!receipt?.isFile()) {
    return
  }
  const users = join(folder, RELEASE_USERS_DIRECTORY)
  // Non-recursive: a release reclaimed meanwhile must not reappear as an empty folder.
  await mkdir(users).catch((error: NodeJS.ErrnoException) =>
    error.code === 'EEXIST' ? undefined : Promise.reject(error)
  )
  // The record's time (and on Linux the process's start ticks) tells a reused pid from the user.
  const ticks = process.platform === 'linux' ? await linuxProcessStartTicks(pid) : null
  await writeFile(join(users, String(pid)), ticks ? `${Date.now()} ${ticks}` : String(Date.now()))
}
