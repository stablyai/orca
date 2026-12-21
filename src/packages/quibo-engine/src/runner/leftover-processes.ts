import { readlink, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { SessionState } from '../contracts'
import type { Exec } from './orca/orca-cli'
import type { createSessionRecords, SessionRecord } from './orca/session-records'

const POLL_MS = 250
const SCAN_TIMEOUT_MS = 10_000

let reportedUnsupported = false

type ProcessRow = { pid: number; parent: number; startedAt: number; executable: string }

export type LeftoverScope = {
  path: string
  /** Other tickets' workspaces, which may be nested in this one. */
  excluding?: string[]
  /** Only processes started since then (epoch ms). */
  since?: number
  /** How long processes of a terminal that just closed get to exit or be orphaned. */
  settleMs?: number
  graceMs?: number
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

const spellings = async (path: string) => [path, await realpath(path).catch(() => path)]

/** Seconds in ps's `[[dd-]hh:]mm:ss`, the only age that both macOS and Linux print. */
function elapsedSeconds(etime: string): number {
  const dash = etime.indexOf('-')
  const days = dash === -1 ? 0 : Number(etime.slice(0, dash))
  const clock = etime.slice(dash + 1).split(':')
  return clock.reduce((total, part) => total * 60 + Number(part), 0) + days * 86_400
}

async function listProcesses(exec: Exec): Promise<ProcessRow[]> {
  const listed = await exec(
    'ps',
    ['-axww', '-o', 'pid=,ppid=,etime=,comm='],
    undefined,
    { LC_ALL: 'en_US.UTF-8' },
    SCAN_TIMEOUT_MS
  )
  if (listed.code !== 0) {
    throw new Error('ps could not list the processes')
  }
  const now = Date.now()
  return listed.stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d:-]+)\s+(.*)$/.exec(line)
    if (!match) {
      return []
    }
    const [, pid, parent, etime, executable] = match
    const startedAt = now - elapsedSeconds(etime) * 1000
    return [{ pid: Number(pid), parent: Number(parent), startedAt, executable }]
  })
}

/** Working folders by pid; those of other users are missing. */
async function workingFolders(exec: Exec, rows: ProcessRow[]): Promise<Map<number, string>> {
  const folders = new Map<number, string>()
  if (process.platform === 'linux') {
    for (const { pid } of rows) {
      const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => null)
      if (cwd) {
        folders.set(pid, cwd.replace(/ \(deleted\)$/, ''))
      }
    }
    return folders
  }
  // lsof exits 1 whenever any process could not be read, so only its output counts.
  const { stdout } = await exec(
    'lsof',
    ['-w', '-n', '-P', '-a', '-d', 'cwd', '-Fpn'],
    undefined,
    { LC_ALL: 'en_US.UTF-8' },
    SCAN_TIMEOUT_MS
  )
  let pid = 0
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1))
    } else if (line.startsWith('n')) {
      folders.set(pid, line.slice(1))
    }
  }
  return folders
}

/** Quibo itself and terminal servers host live sessions, wherever they were started from. */
function hostsTerminals(executable: string): boolean {
  return (
    /^(quibo|orca|herdr|tmux|screen)/i.test(basename(executable)) ||
    /\/(quibo|orca)[^/]*\.app\//i.test(executable)
  )
}

/** `orphaned` ones may be stopped; `attached` ones still belong to a terminal or another program. */
async function scan(exec: Exec, scope: LeftoverScope) {
  const rows = await listProcesses(exec)
  const folders = await workingFolders(exec, rows)
  const roots = await spellings(scope.path)
  const excluded = (await Promise.all((scope.excluding ?? []).map(spellings))).flat()
  const inWorkspace = (path: string | undefined) =>
    path !== undefined &&
    isAbsolute(path) &&
    roots.some((root) => contains(root, path)) &&
    !excluded.some((other) => contains(other, path))

  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const inside = new Map<number, ProcessRow>()
  for (const row of rows) {
    if (process.platform === 'linux') {
      // ps cuts the name to 15 characters there.
      const link = await readlink(`/proc/${row.pid}/exe`).catch(() => null)
      row.executable = link?.replace(/ \(deleted\)$/, '') ?? row.executable
    }
    const byFolder = inWorkspace(folders.get(row.pid)) && !hostsTerminals(row.executable)
    if (row.pid > 1 && row.pid !== process.pid && (byFolder || inWorkspace(row.executable))) {
      inside.set(row.pid, row)
    }
  }

  const isOrphaned = (row: ProcessRow): boolean => {
    const seen = new Set<number>()
    for (let current = row; !seen.has(current.pid);) {
      seen.add(current.pid)
      const parent = byPid.get(current.parent)
      // Linux user sessions hand orphans to `systemd --user` instead of pid 1.
      if (current.parent === 1 || (parent && basename(parent.executable) === 'systemd')) {
        return true
      }
      if (!parent || !inside.has(parent.pid)) {
        return false
      }
      current = parent
    }
    return false
  }
  const recent = [...inside.values()].filter((row) => row.startedAt >= (scope.since ?? 0))
  const orphaned = recent.filter(isOrphaned)
  return { orphaned, attached: recent.length - orphaned.length }
}

function signal(pid: number, name: 'SIGTERM' | 'SIGKILL'): boolean {
  try {
    return process.kill(pid, name)
  } catch {
    return false
  }
}

/** Stops what a finished run left behind in its workspace; returns the pids it signalled. */
export async function stopLeftoverProcesses(exec: Exec, scope: LeftoverScope): Promise<number[]> {
  if (process.platform === 'win32') {
    // Windows does not expose another process's working folder.
    if (!reportedUnsupported) {
      reportedUnsupported = true
      console.log('[runner] leftover processes are not stopped after a run: unsupported on Windows')
    }
    return []
  }
  const settled = Date.now() + (scope.settleMs ?? 1000)
  let found = await scan(exec, scope)
  while (found.attached > 0 && Date.now() < settled) {
    await delay(POLL_MS)
    found = await scan(exec, scope)
  }
  const stopped = found.orphaned.filter(({ pid }) => signal(pid, 'SIGTERM'))
  if (stopped.length === 0) {
    return []
  }
  const pids = new Set(stopped.map(({ pid }) => pid))
  const deadline = Date.now() + (scope.graceMs ?? 5000)
  let remaining = stopped
  do {
    await delay(POLL_MS)
    // Scanned again, so a pid the system reused is never killed.
    remaining = (await scan(exec, scope)).orphaned.filter(({ pid }) => pids.has(pid))
  } while (remaining.length > 0 && Date.now() < deadline)
  const killed = new Set(
    remaining.filter(({ pid }) => signal(pid, 'SIGKILL')).map(({ pid }) => pid)
  )
  const names = stopped.map(
    ({ pid, executable }) =>
      `${basename(executable)} (${pid}, ${killed.has(pid) ? 'SIGKILL' : 'SIGTERM'})`
  )
  console.log(`[runner] stopped processes left in ${scope.path}: ${names.join(', ')}`)
  return [...pids]
}

type SessionDeps = {
  exec: Exec
  records: ReturnType<typeof createSessionRecords>
  probe: (record: SessionRecord) => Promise<SessionState>
}

/** Never throws: a leftover process must not change how a run ends. */
export async function stopSessionLeftovers(
  record: SessionRecord | null,
  { exec, records, probe }: SessionDeps
): Promise<void> {
  if (!record || record.cleaned) {
    return
  }
  try {
    const others = (await records.all()).filter((other) => other.id !== record.id && !other.cleaned)
    const own = [record]
    for (const other of others.filter((entry) => entry.workspacePath === record.workspacePath)) {
      const sameTicket = other.ticketId === record.ticketId
      // Someone else's agent may have started whatever runs in a shared workspace.
      if (!(sameTicket && other.result) && (await probe(other)) !== 'dead') {
        return
      }
      if (sameTicket) {
        own.push(other)
      }
    }
    const starts = own.flatMap(({ startedAt }) => (startedAt === undefined ? [] : [startedAt]))
    const since = starts.length === own.length ? Math.min(...starts) : undefined
    const excluding = others
      .map((other) => other.workspacePath)
      .filter((path) => path !== record.workspacePath && contains(record.workspacePath, path))
    // A person's own folder: what they started themselves looks the same, so only report it.
    if (record.kind === 'folder') {
      if (since !== undefined && process.platform !== 'win32') {
        const { orphaned } = await scan(exec, { path: record.workspacePath, excluding, since })
        if (orphaned.length > 0) {
          console.warn(
            `[runner] left running in folder ${record.workspacePath} (not stopped): ${orphaned.map(({ pid }) => pid).join(', ')}`
          )
        }
      }
      return
    }
    await stopLeftoverProcesses(exec, { path: record.workspacePath, excluding, since })
  } catch (error) {
    console.error(`[runner] could not stop processes left in ${record.workspacePath}`, error)
  }
}
