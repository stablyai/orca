// Processes launched from a managed runtime release record their pid inside it, so reclaim
// skips releases a live terminal, chat or sign-in still runs, and records die with their process.

import { randomUUID } from 'node:crypto'
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { readPosixProcessRow } from '../provider-process/provider-process-row-read'
import { readWindowsProcessCreationTime } from '../windows/windows-process-table'

export const RELEASE_USERS_DIRECTORY = '.orca-users'
/** A record being written, named for the writing process: `.staged-<writer pid>-<id>`. */
export const STAGED_RECORD = '.staged-'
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
  if (folders.size === 0) {
    return
  }
  const write = recordUsers([...folders], pid)
  pendingRecords.add(write)
  await write.finally(() => pendingRecords.delete(write))
}

const pendingRecords = new Set<Promise<void>>()

/** Waits for records this process started writing, so reclaim never reads before one lands. */
export async function settleRuntimeReleaseUserRecords(): Promise<void> {
  await Promise.all(pendingRecords)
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
  // Read once, and only once a folder proves to be a release.
  let identity: Promise<string | null> | undefined
  const startIdentity = () => (identity ??= processStartIdentity(pid))
  await Promise.all(
    folders.map((folder) =>
      recordUser(folder, pid, startIdentity).catch((error: unknown) => {
        console.warn('[managed-runtime] release user not recorded:', error)
      })
    )
  )
}

// The shapes processStartIdentity writes; anything else can't name a process.
const START_IDENTITY =
  /^(?:clock-tick:\d+|microsecond:\d+:\d+|creation-ms:\d+|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/

/**
 * When `pid` was created, as an exact token: Linux start ticks, macOS start microseconds (whole
 * seconds when only ps answers), Windows creation time. Null when it can't be read.
 */
export async function processStartIdentity(pid: number, like?: string): Promise<string | null> {
  if (like !== undefined && !START_IDENTITY.test(like)) {
    return null
  }
  if (process.platform === 'win32') {
    const created = readWindowsProcessCreationTime(pid)
    return created === null ? null : `creation-ms:${created}`
  }
  // Read in the resolution the record used, so equal tokens mean the same process.
  const resolution = like?.startsWith('clock-tick:')
    ? 'clock-tick'
    : like?.startsWith('microsecond:')
      ? 'microsecond'
      : like
        ? 'second'
        : undefined
  const row = await readPosixProcessRow(pid, resolution)
  return row === null || row === 'unverifiable' ? null : row.startedAt
}

async function recordUser(
  folder: string,
  pid: number,
  startIdentity: () => Promise<string | null>
): Promise<void> {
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
  // The process's creation time tells a reused pid from the user; an empty record can't, so it keeps the release.
  // Written beside it and renamed in, so the app and the daemon recording one shell never interleave.
  const staged = join(users, `${STAGED_RECORD}${process.pid}-${randomUUID()}`)
  try {
    await writeFile(staged, (await startIdentity()) ?? '')
    await rename(staged, join(users, String(pid)))
  } catch (error) {
    await unlink(staged).catch(() => undefined)
    throw error
  }
  await pruneExitedUsers(users, pid)
}

// Records this process wrote, oldest checked first, across every release.
const recordedHere: { users: string; pid: number }[] = []
const CHECKS_PER_WRITE = 2

// Reclaim prunes too, but only at startup and installs. Checking two of this process's own records
// per write drops exited ones at least as fast as launches add them, at constant cost per launch,
// so what this keeps is bounded by the processes still running.
async function pruneExitedUsers(users: string, pid: number): Promise<void> {
  recordedHere.push({ users, pid })
  for (let check = 0; check < CHECKS_PER_WRITE && recordedHere.length > 1; check += 1) {
    const oldest = recordedHere.shift()!
    if (processExists(oldest.pid)) {
      recordedHere.push(oldest)
    } else {
      await unlink(join(oldest.users, String(oldest.pid))).catch(() => undefined)
    }
  }
}
