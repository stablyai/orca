/** Whether moved workspaces' folders are there, without letting a drive that hangs hold up other file work. */
import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { distroKeptStopped } from '../../git/worktrees/catalog/worktree-stopped-distro'

type DriveChecks = {
  /** The last check in line: a call that hangs keeps one of Node's few file workers, so one runs at a time. */
  last: Promise<unknown>
  waiting: Map<string, Promise<boolean>>
  hangs: boolean
}

const FOLDER_CHECK_TIMEOUT_MS = 2_000
const drives = new Map<string, DriveChecks>()

/** False as well when no answer comes in time, and at once while the drive's last check still hangs. */
export function isFolderInReach(
  path: string,
  isFolder: (path: string) => Promise<boolean> = isDirectory
): Promise<boolean> {
  return checkMovedPath(path, 'directory', isFolder)
}

// Different questions about one path (e.g. missing vs reachable) must not share an answer.
export function checkMovedPath(
  path: string,
  kind: string,
  probe: (path: string) => Promise<boolean>
): Promise<boolean> {
  const key = JSON.stringify([kind, path])
  const drive = win32.parse(path).root.toLowerCase()
  const checks = drives.get(drive) ?? { last: Promise.resolve(), waiting: new Map(), hangs: false }
  drives.set(drive, checks)
  let check = checks.waiting.get(key)
  if (!check) {
    check = checks.last
      .then(() => (checks.hangs ? false : answerInTime(checks, path, probe)))
      .finally(() => checks.waiting.delete(key))
    checks.waiting.set(key, check)
    checks.last = check
  }
  return withTimeout(check, FOLDER_CHECK_TIMEOUT_MS, false)
}

async function answerInTime(
  checks: DriveChecks,
  path: string,
  isFolder: (path: string) => Promise<boolean>
): Promise<boolean> {
  const call = isFolder(path).catch(() => false)
  const answer = await withTimeout<boolean | null>(call, FOLDER_CHECK_TIMEOUT_MS, null)
  if (answer === null) {
    checks.hangs = true
    void call.then(() => {
      checks.hangs = false
    })
  }
  return answer ?? false
}

// The letter may lead into a distro by now, which a look would start.
const isDirectory = async (path: string): Promise<boolean> =>
  (await distroKeptStopped(path)) === null && (await stat(path)).isDirectory()
