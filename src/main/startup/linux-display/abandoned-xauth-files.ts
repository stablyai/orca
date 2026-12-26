import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, readlinkSync } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { hasErrorCode } from '../../../shared/errors/errno-code'

const XAUTH_FILE_NAME = /^xauth-\d+-([0-9a-f]{12})-(\d+)-[0-9a-f]{8}$/

/** Identifies this boot and PID namespace: only there does /proc prove a file's owner is gone. */
export function processNamespaceToken(): string | null {
  try {
    const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
    const pidNamespace = readlinkSync('/proc/self/ns/pid')
    return createHash('sha256').update(`${bootId} ${pidNamespace}`).digest('hex').slice(0, 12)
  } catch {
    return null
  }
}

export function xauthFileName(
  displayNumber: number,
  namespaceToken: string | null,
  creatorPid: number
): string {
  const unique = randomBytes(4).toString('hex')
  return `xauth-${displayNumber}-${namespaceToken ?? 'unscoped'}-${creatorPid}-${unique}`
}

function isProcessGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return hasErrorCode(error, 'ESRCH')
  }
}

/** Rejects when a live process cannot be read, because it could be the one still using a file. */
async function readLiveCommandLines(): Promise<string[]> {
  const commandLines: string[] = []
  // One at a time: a busy host has enough processes to exhaust file descriptors in parallel.
  for (const pid of (await readdir('/proc')).filter((name) => /^\d+$/.test(name))) {
    try {
      commandLines.push(await readFile(`/proc/${pid}/cmdline`, 'utf8'))
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT') && !hasErrorCode(error, 'ESRCH')) {
        throw error
      }
    }
  }
  return commandLines
}

async function listOwnDirectory(directory: string): Promise<string[]> {
  try {
    const stat = await lstat(directory)
    return stat.isDirectory() && stat.uid === process.getuid?.() ? await readdir(directory) : []
  } catch {
    return []
  }
}

/** Files from the live one's namespace whose creator exited and that no process names, such as Xvfb's `-auth`. */
export async function findAbandonedXauthFiles(
  directories: readonly string[],
  liveAuthFile: string
): Promise<string[]> {
  const token = XAUTH_FILE_NAME.exec(basename(liveAuthFile))?.[1]
  if (!token) {
    return []
  }
  const listings = await Promise.all(
    directories.map(async (directory) =>
      (await listOwnDirectory(directory)).map((name) => ({ name, path: join(directory, name) }))
    )
  )
  // Check creators before reading /proc: once one is gone, any Xvfb it started is already listed.
  const orphans = listings.flat().filter(({ name }) => {
    const match = XAUTH_FILE_NAME.exec(name)
    return match !== null && match[1] === token && isProcessGone(Number(match[2]))
  })
  if (orphans.length === 0) {
    return []
  }
  const commandLines = await readLiveCommandLines()
  return orphans
    .filter(({ name }) => !commandLines.some((commandLine) => commandLine.includes(name)))
    .map(({ path }) => path)
}
