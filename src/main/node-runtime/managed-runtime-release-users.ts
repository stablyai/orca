// Processes launched from a managed runtime release record their pid inside it, so reclaim
// skips releases a live terminal, chat or sign-in still runs, and records die with their process.

import { mkdir, stat, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

export const RELEASE_USERS_DIRECTORY = '.orca-users'
// Written last when a release is published (managed-runtime-release.ts).
const RELEASE_RECEIPT = '.install-complete.json'
// Every runtime keeps releases in <data>/agent-runtimes/<runtime>/<release>; read from the path so
// processes without Orca's app environment (the terminal daemon) record too.
const RELEASE_FOLDER = /^(.*[\\/]agent-runtimes[\\/][^\\/.][^\\/]*[\\/][^\\/.][^\\/]*)(?:[\\/]|$)/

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
  // The time recorded tells a reused pid (a process started later) from the user.
  await writeFile(join(users, String(pid)), String(Date.now()))
}
