/** Stop only standalone Orca SSH forwards whose owner is gone. Leave user SSH and live Orca tunnels alone. */
import { readFile } from 'node:fs/promises'
import { standaloneForwardPort } from '../system-ssh-args'
import { parseWindowsCommandLine } from '@orca/process-host/windows-command-line'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { readWindowsProcessTableFresh } from '../../../windows/windows-process-table'
import { windowsDiscovery } from '../../../worker-thread-child-process/windows-discovery'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimeMs
} from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'

export type SshForwardProcessRow = {
  pid: number
  ppid: number
  command: string
  /** Windows creation time; `startTime` is the posix tables' opaque start marker. */
  creationTimeMs?: number
  startTime?: string
}

type OrphanedForwardDeps = {
  listProcesses: () => Promise<SshForwardProcessRow[]>
  kill: (pid: number, signal: NodeJS.Signals | 0) => void
  readStartTimeMs: (pid: number) => Promise<number | null>
  readLinuxArgv: (pid: number) => Promise<string[] | null>
  platform: NodeJS.Platform
}

const DEFAULT_DEPS: OrphanedForwardDeps = {
  listProcesses: () =>
    process.platform === 'win32'
      ? readWindowsProcessTableFresh()
      : getFreshShellForegroundSnapshot(),
  kill: (pid, signal) => {
    process.kill(pid, signal)
  },
  async readStartTimeMs(pid) {
    if (process.platform === 'win32' && windowsDiscovery) {
      const result = await windowsDiscovery.query({ kind: 'identity', pid }).catch(() => null)
      return result?.kind === 'identity' ? result.born : null
    }
    return readProcessStartTimeMs(pid)
  },
  async readLinuxArgv(pid) {
    const line = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
    return line.endsWith('\0') ? line.slice(0, -1).split('\0') : null
  },
  platform: process.platform
}

const EXIT_POLL_MS = 50
const TERM_WAIT_MS = 2_000
const KILL_WAIT_MS = 500

// Init and the per-user subreapers an orphan is handed to.
const REAPER_NAMES = new Set(['init', 'launchd', 'systemd'])

function programName(executable: string): string {
  return (executable.replaceAll('"', '').split(/[\\/]/).pop() ?? '').toLowerCase()
}

function splitExecutable(command: string): { name: string; rest: string } {
  const end = command.startsWith('"') ? command.indexOf('"', 1) + 1 : command.search(/\s|$/)
  return { name: programName(command.slice(0, end)), rest: command.slice(end).trim() }
}

function executableName(command: string): string {
  return splitExecutable(command).name
}

// Orca's own options that older builds omitted: LogLevel=INFO (pre #24863), `-S none`, forward keepalives, and no FIDO keys on managed tunnels.
const LATER_ADDED_FORWARD_ARG_PAIRS: readonly (readonly [string, string])[] = [
  ['-o', 'SecurityKeyProvider=none'],
  ['-o', 'LogLevel=INFO'],
  ['-S', 'none'],
  ['-o', 'ServerAliveInterval=15'],
  ['-o', 'ServerAliveCountMax=3']
]

function laterAddedForwardArgPairIndex(args: readonly string[], index: number): number {
  return LATER_ADDED_FORWARD_ARG_PAIRS.findIndex(
    ([option, value]) => args[index] === option && args[index + 1] === value
  )
}

/** Orca's leading options end after `-T` and its trailing later-added pairs; routing such as a ProxyCommand follows. */
function orcaLeadingOptionsEnd(args: readonly string[]): number {
  let end = args.indexOf('-T')
  if (end === -1) {
    return 0
  }
  end += 1
  while (laterAddedForwardArgPairIndex(args, end) !== -1) {
    end += 2
  }
  return end
}

// Accept historical Orca argv: ExitOnForwardFailure=yes (pre STA-10471), BatchMode=no managed tunnels, or missing later-added leading pairs.
function normalizeForwardArgv(args: readonly string[]): string[] {
  const normalized: string[] = []
  const leadingEnd = orcaLeadingOptionsEnd(args)
  // Why once per pair: a duplicated pair is not argv Orca ever produced, so it must still mismatch.
  const droppedPairs = new Set<number>()
  for (let index = 0; index < args.length; index += 1) {
    const pairIndex = index < leadingEnd ? laterAddedForwardArgPairIndex(args, index) : -1
    if (pairIndex !== -1 && !droppedPairs.has(pairIndex)) {
      droppedPairs.add(pairIndex)
      index += 1
      continue
    }
    const arg = args[index] ?? ''
    normalized.push(arg.replace(/^(BatchMode|ExitOnForwardFailure)=(?:yes|no)$/, '$1=*'))
  }
  return normalized
}

function sshArgv(command: string, platform: NodeJS.Platform): string[] | null {
  if (platform === 'win32') {
    // Why parse: Windows reports the quoted line, e.g. `-i "C:\Users\Jane Doe\.ssh\id_ed25519"`.
    const [executable = '', ...args] = parseWindowsCommandLine(command)
    const name = programName(executable)
    return name === 'ssh' || name === 'ssh.exe' ? args : null
  }
  const { name, rest } = splitExecutable(command)
  return name === 'ssh' || name === 'ssh.exe' ? rest.split(' ') : null
}

/** Extra argv belongs to another SSH invocation; require the complete Orca forward. */
function isOrcaForward(
  command: string,
  expectedArgs: readonly string[],
  platform: NodeJS.Platform
): boolean {
  const argv = sshArgv(command, platform)
  if (!argv) {
    return false
  }
  // POSIX tables lose argv quoting; tokenize expected and observed commands alike to match spaced values.
  const expectedTokens = platform === 'win32' ? expectedArgs : expectedArgs.join(' ').split(' ')
  const actual = normalizeForwardArgv(argv)
  const expected = normalizeForwardArgv(expectedTokens)
  return actual.length === expected.length && actual.every((arg, index) => arg === expected[index])
}

function parentIsGone(
  row: SshForwardProcessRow,
  byPid: Map<number, SshForwardProcessRow>,
  platform: NodeJS.Platform
): boolean {
  const parent = byPid.get(row.ppid)
  if (platform === 'win32') {
    // Windows never reparents; a recycled pid shows up as a parent younger than its child.
    return (
      !parent ||
      (parent.creationTimeMs !== undefined &&
        row.creationTimeMs !== undefined &&
        parent.creationTimeMs > row.creationTimeMs)
    )
  }
  return row.ppid <= 1 || !parent || REAPER_NAMES.has(executableName(parent.command))
}

export function findOrphanedOrcaSshForward(
  rows: readonly SshForwardProcessRow[],
  expectedArgs: readonly string[],
  platform: NodeJS.Platform
): SshForwardProcessRow | null {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  return (
    rows.find(
      (row) =>
        isOrcaForward(row.command, expectedArgs, platform) && parentIsGone(row, byPid, platform)
    ) ?? null
  )
}

function isGone(pid: number, kill: OrphanedForwardDeps['kill']): boolean {
  try {
    kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}

async function waitUntilGone(
  pid: number,
  kill: OrphanedForwardDeps['kill'],
  ms: number
): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += EXIT_POLL_MS) {
    if (isGone(pid, kill)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, EXIT_POLL_MS))
  }
  return isGone(pid, kill)
}

/** True when an orphaned Orca forward was signalled; false means nothing was touched. */
export async function stopOrphanedOrcaSshForward(
  localPort: number,
  expectedArgs: readonly string[],
  deps: OrphanedForwardDeps = DEFAULT_DEPS
): Promise<boolean> {
  const find = async (): Promise<SshForwardProcessRow | null> => {
    try {
      return findOrphanedOrcaSshForward(await deps.listProcesses(), expectedArgs, deps.platform)
    } catch {
      return null
    }
  }
  const orphan = await find()
  if (!orphan) {
    return false
  }
  return stopForward(orphan, localPort, await deps.readStartTimeMs(orphan.pid), find, deps)
}

export async function stopLeftoverOrcaSshForwards(
  deps: OrphanedForwardDeps = DEFAULT_DEPS
): Promise<void> {
  function parentGone(ppid: number, command?: string): boolean {
    if (ppid === process.pid) {
      return false
    }
    if (deps.platform === 'win32') {
      return command === undefined
    }
    if (ppid <= 1) {
      return !command || !/(?:^|[/("])(?:orca|electron)\b/i.test(command)
    }
    // A missing POSIX row proves nothing. Only known Linux subreapers adopt helpers here.
    return (
      deps.platform === 'linux' &&
      command !== undefined &&
      (/^\S*\/systemd --user(?: |$)/.test(command) ||
        /^(?:\S*\/)?orca-provider-exec --cli-input-fd7 /.test(command))
    )
  }

  // POSIX start times come from a separate read. Reject PIDs born during the capture.
  const beforeCapture = Date.now() - PROCESS_START_TIME_TOLERANCE_MS
  const rows = await deps.listProcesses()
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const candidates = []
  for (const row of rows) {
    let args = parentGone(row.ppid, byPid.get(row.ppid)?.command)
      ? sshArgv(row.command, deps.platform)
      : null
    if (!args) {
      continue
    }
    const started =
      deps.platform === 'win32' ? row.creationTimeMs : await deps.readStartTimeMs(row.pid)
    if (started == null || started >= beforeCapture) {
      continue
    }
    if (deps.platform === 'linux') {
      const argv = await deps.readLinuxArgv(row.pid)
      if (!argv || argv[0] !== row.command.split(' ', 1)[0] || argv.join(' ') !== row.command) {
        continue
      }
      args = argv.slice(1)
    }
    const port = standaloneForwardPort(args)
    if (port !== null) {
      candidates.push({ row, port, started })
    }
  }
  for (const { row, port, started } of candidates) {
    const find = async (): Promise<SshForwardProcessRow | null> => {
      const fresh = new Map((await deps.listProcesses()).map((item) => [item.pid, item]))
      const current = fresh.get(row.pid)
      return current?.command === row.command &&
        parentGone(current.ppid, fresh.get(current.ppid)?.command)
        ? current
        : null
    }
    await stopForward(row, port, started, find, deps)
  }
}

async function stopForward(
  orphan: SshForwardProcessRow,
  localPort: number,
  startedAtMs: number | null,
  find: () => Promise<SshForwardProcessRow | null>,
  deps: OrphanedForwardDeps
): Promise<boolean> {
  if (startedAtMs === null || (await deps.readStartTimeMs(orphan.pid)) !== startedAtMs) {
    return false
  }
  console.warn(
    `[ssh] Stopping a forward a previous Orca left on 127.0.0.1:${localPort} (pid ${orphan.pid})`
  )
  try {
    deps.kill(orphan.pid, 'SIGTERM')
    if (await waitUntilGone(orphan.pid, deps.kill, TERM_WAIT_MS)) {
      return true
    }
    // Re-prove pid identity/start time before SIGKILL; unreadable or reused pids must never be signalled.
    const still = await find()
    const stillStartedAtMs = await deps.readStartTimeMs(orphan.pid)
    if (still?.pid === orphan.pid && stillStartedAtMs === startedAtMs) {
      deps.kill(orphan.pid, 'SIGKILL')
      await waitUntilGone(orphan.pid, deps.kill, KILL_WAIT_MS)
    }
  } catch {
    // Exited between the table read and the signal; the caller's retry decides.
  }
  return true
}
