// Processes launched from a managed runtime release record their pid inside it, so reclaim
// skips releases a live terminal, chat or sign-in still runs, and records die with their process.

import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { parseLinuxProcStatStartTime } from '../../shared/process-observation/tables/process-table-snapshot-reader'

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
  program: string | readonly (string | undefined)[] | undefined,
  pid: number | null | undefined
): void {
  const folders = env?.ORCA_MANAGED_AGENT_PATH?.split(
    process.platform === 'win32' ? ';' : delimiter
  )
  const programs = typeof program === 'string' || program === undefined ? [program] : program
  void noteRuntimeReleaseUser([...programs, ...(folders ?? [])], pid)
}

export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

async function recordUsers(folders: readonly string[], pid: number): Promise<void> {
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
  await pruneExitedUsers(users)
}

const writesSincePrune = new Map<string, number>()
const PRUNE_EVERY_WRITES = 256

// Reclaim prunes too, but only at startup and installs; many launches between them would pile up.
async function pruneExitedUsers(users: string): Promise<void> {
  const writes = (writesSincePrune.get(users) ?? 0) + 1
  writesSincePrune.set(users, writes % PRUNE_EVERY_WRITES)
  if (writes < PRUNE_EVERY_WRITES) {
    return
  }
  for (const name of await readdir(users).catch((): string[] => [])) {
    const pid = Number(name)
    if (!(Number.isSafeInteger(pid) && pid > 0 && processExists(pid))) {
      await unlink(join(users, name)).catch(() => undefined)
    }
  }
}
