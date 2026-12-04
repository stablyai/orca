// Finds processes running from managed runtime releases whether or not they recorded themselves
// (an older Orca's helpers, a record still being written), for reclaim only.

import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { runProcess } from '@orca/process-host'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { captureProcessTable } from '../../shared/process-observation/tables/process-table-ps-capture'
import { psLocaleEnvironment } from '../../shared/process-observation/tables/ps-locale-environment'
import { readWindowsProcessTableFresh } from '../windows/windows-process-table'

const SCAN_TIMEOUT_MS = 10_000

/**
 * Which of `folders` a running process executes from or names in its command line (macOS also
 * counts any open file). Null when some process that may be one can't be inspected: unknown use
 * keeps every release. `names` are the releases' file names, to spot an uninspectable user.
 */
export function scanReleaseProcesses(
  folders: readonly string[],
  names: ReadonlySet<string>
): Promise<Set<string> | null> {
  // Every runtime reclaims at startup: requests made while a scan runs share the next one.
  if (!next) {
    const batch: Batch = { folders: new Set(), names: new Set(), scan: Promise.resolve(null) }
    batch.scan = tail.then(() => {
      next = next === batch ? null : next
      return scanNow([...batch.folders], batch.names)
    })
    tail = batch.scan.then(() => undefined)
    next = batch
  }
  const batch = next
  folders.forEach((folder) => batch.folders.add(folder))
  names.forEach((name) => batch.names.add(name))
  return batch.scan
}

type Batch = { folders: Set<string>; names: Set<string>; scan: Promise<Set<string> | null> }
let tail: Promise<void> = Promise.resolve()
let next: Batch | null = null

async function scanNow(
  folders: readonly string[],
  names: ReadonlySet<string>
): Promise<Set<string> | null> {
  if (folders.length === 0) {
    return new Set()
  }
  try {
    if (process.platform === 'win32') {
      return await scanWindows(folders, names)
    }
    // Another user's process can only run a release it can reach.
    const othersMayReach = await reachableByOtherUsers(folders)
    const foreign = othersMayReach ? names : new Set<string>()
    if (process.platform === 'linux') {
      return await scanLinux(folders, names, foreign, othersMayReach)
    }
    return await scanMac(folders, foreign)
  } catch {
    return null
  }
}

/** Whether a user other than the owner may traverse into any of `folders`; true when unknown. */
async function reachableByOtherUsers(folders: readonly string[]): Promise<boolean> {
  let known = false
  for (const folder of folders) {
    let closed = false
    let readable = true
    for (let path = folder; ; path = dirname(path)) {
      const mode = await lstat(path).then(
        (stats) => stats.mode,
        () => null
      )
      if (mode === null) {
        readable = false
        break
      }
      // Neither group nor others may search this directory, so nothing below it is reachable.
      if ((mode & 0o011) === 0) {
        closed = true
      }
      if (dirname(path) === path) {
        break
      }
    }
    if (readable && !closed) {
      return true
    }
    known ||= readable
  }
  return !known
}

/** Whether `text` names `folder` itself or a path inside it, not a sibling sharing its prefix. */
function mentions(text: string, folder: string): boolean {
  for (let at = text.indexOf(folder); at !== -1; at = text.indexOf(folder, at + 1)) {
    const next = text[at + folder.length]
    if (next === undefined || next === '/' || next === '\\' || next === '"' || /\s/.test(next)) {
      return true
    }
  }
  return false
}

function usedFolders(texts: readonly string[], folders: readonly string[], used: Set<string>) {
  for (const folder of folders) {
    if (texts.some((text) => mentions(text, folder))) {
      used.add(folder)
    }
  }
}

async function scanLinux(
  folders: readonly string[],
  names: ReadonlySet<string>,
  foreign: ReadonlySet<string>,
  othersMayReach: boolean
) {
  // hidepid hides other users' processes, which matters only if they could reach the releases.
  const mounts = othersMayReach ? await readFile('/proc/self/mountinfo', 'utf8') : ''
  if (/(^|[ ,])hidepid=[^0, \n]/m.test(mounts)) {
    return null
  }
  // comm holds at most 15 bytes.
  const comm15 = (set: ReadonlySet<string>) => new Set([...set].map((name) => name.slice(0, 15)))
  const comms = comm15(names)
  const foreignComms = comm15(foreign)
  const uid = process.getuid?.()
  const used = new Set<string>()
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) {
      continue
    }
    const exe = await readlink(`/proc/${pid}/exe`).catch((error: NodeJS.ErrnoException) => error)
    if (typeof exe !== 'string' && exe.code !== 'ENOENT' && exe.code !== 'ESRCH') {
      // Another user's or a non-dumpable process: only one named like a release file may use it.
      const comm = (await readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '')).trim()
      if (comms.has(comm)) {
        const owner = await stat(`/proc/${pid}`).then(
          (stats) => stats.uid,
          () => null
        )
        if (owner === null || owner === uid || foreignComms.has(comm)) {
          return null
        }
      }
    }
    const cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
    const texts = cmdline.split('\0')
    if (typeof exe === 'string') {
      texts.push(exe)
    }
    usedFolders(texts, folders, used)
  }
  return used
}

async function scanWindows(folders: readonly string[], names: ReadonlySet<string>) {
  // A running release executable also locks its folder, so retiring it by rename fails.
  const lower = folders.map((folder) => folder.toLowerCase())
  const lowerNames = new Set([...names].map((name) => name.toLowerCase()))
  const used = new Set<string>()
  for (const row of await readWindowsProcessTableFresh()) {
    if (!row.command) {
      // A process that denied its command line may be one of them.
      if (lowerNames.has(row.name.toLowerCase())) {
        return null
      }
      continue
    }
    const command = row.command.toLowerCase()
    lower.forEach((folder, index) => {
      if (mentions(command, folder)) {
        used.add(folders[index]!)
      }
    })
  }
  return used
}

async function scanMac(folders: readonly string[], foreign: ReadonlySet<string>) {
  const uid = process.getuid?.()
  // lsof omits other users' processes without saying so; ps still names them, by path when it can.
  const others = foreign.size > 0 ? await captureProcessTable(['-axo', 'uid=,comm=']) : ''
  for (const line of others.split('\n')) {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    const program = match?.[2] ?? ''
    if (
      match &&
      Number(match[1]) !== uid &&
      foreign.has(basename(program)) &&
      (!program.includes('/') || folders.some((folder) => mentions(program, folder)))
    ) {
      return null
    }
  }
  // Every command line, then every open file (running executables, libraries, cwd). -b keeps a
  // dead network mount from leaving stuck helpers; the releases' own disk is local (checked first).
  const commands = await captureProcessTable(['-axww', '-o', 'command='])
  const lsof = await runProcess({
    program: '/usr/sbin/lsof',
    args: [...LSOF_NONBLOCKING_ARGS, '-nP', '-F', 'n'],
    env: psLocaleEnvironment(),
    timeoutMs: SCAN_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024 * 1024
  })
  if (lsof.code !== 0 || lsof.timedOut || lsof.outputTruncated) {
    return null
  }
  // Searched as whole texts: one pass per folder, no per-line copies of a large listing.
  const used = new Set<string>()
  usedFolders([commands, lsof.stdout], folders, used)
  return used
}

/**
 * Whether the releases sit on this machine's own disk. Processes on another host sharing a
 * network home can't be seen here, so their releases are never provably unused.
 */
export async function releaseRootIsHostLocal(root: string): Promise<boolean> {
  try {
    if (process.platform === 'win32') {
      // Windows resolves a mapped network drive to its UNC share.
      const real = await realpath(root)
      return !real.startsWith('\\\\') || /^\\\\\?\\[A-Za-z]:/.test(real)
    }
    // df -l lists only local filesystems, and fails or prints no row for a remote one.
    const df = await runProcess({
      program: 'df',
      args: ['-lP', root],
      timeoutMs: SCAN_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024
    })
    return (
      df.code === 0 &&
      !df.timedOut &&
      df.stderr.trim() === '' &&
      df.stdout.trim().split('\n').length >= 2
    )
  } catch {
    return false
  }
}
