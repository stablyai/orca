import { runProcess } from '@orca/process-host'
import { walkLinuxProcesses } from '#shared/process-observation/tables/linux-proc-process-walk'
import { childrenByParent, descendants } from '#shared/process-observation/tables/process-tree-walk'
import { readDetachedTerminalHostPids } from '../../pty/rust-pty-host/rust-pty-host-pid-files'
import { readWindowsProcessIdentityTableFresh } from '../../windows/windows-process-table'

// A headless server may have nobody available to restart a genuinely hung daemon.
export function shouldPreserveDaemonWork(isServeMode: boolean): boolean {
  return !isServeMode || process.env.ORCA_SERVE_PRESERVE_DAEMON_WORK === '1'
}

const PS_TIMEOUT_MS = 5_000
// About 19,000 processes; bounds the parse on the main thread.
const PS_MAX_OUTPUT_BYTES = 2 * 1024 * 1024
// One -o per column: old procps reads a comma list as one column's title.
const PS_COLUMNS = ['pid=', 'ppid=', 'tpgid=', 'stat=', 'comm='].flatMap((column) => ['-o', column])
const WINDOWS_CONSOLE_HOSTS = new Set(['conhost.exe', 'openconsole.exe'])

type ProcessRow = {
  parent: number | null
  name: string
  /** A terminal's shell or a chat agent, rather than one of the daemon's own helpers. */
  isWork: boolean
  startedAtMs?: number
}

function posixProcessRow(
  parent: number | null,
  terminalGroup: number,
  state: string,
  name: string
): ProcessRow {
  return {
    parent,
    name,
    // Linux keeps 15 characters of a name, so `orca-provider-exec` reads `orca-provider-e`.
    isWork: !state.startsWith('Z') && (terminalGroup > 0 || name.startsWith('orca-provider-e'))
  }
}

async function readPosixProcessesWithPs(): Promise<Map<number, ProcessRow> | null> {
  // Every user's processes: macOS terminals start under a root-owned `login`.
  const result = await runProcess({
    program: 'ps',
    args: ['-A', ...PS_COLUMNS],
    timeoutMs: PS_TIMEOUT_MS,
    maxOutputBytes: PS_MAX_OUTPUT_BYTES,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
  }).catch(() => null)
  if (!result || result.timedOut || result.outputTruncated || result.code !== 0) {
    return null
  }
  const processes = new Map<number, ProcessRow>()
  for (const line of result.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*?)\s*$/.exec(line)
    if (match) {
      const name = match[5]!.slice(match[5]!.lastIndexOf('/') + 1)
      const row = posixProcessRow(Number(match[2]), Number(match[3]), match[4]!, name)
      processes.set(Number(match[1]), row)
    }
  }
  return processes.size > 0 ? processes : null
}

/** A Linux `ps` can be missing or reject the columns (BusyBox); /proc holds the same facts. */
async function readLinuxProcessesFromProc(): Promise<Map<number, ProcessRow> | null> {
  const processes = await walkLinuxProcesses()
  return (
    processes &&
    new Map(
      [...processes].map(([pid, { parent, terminalGroup, state, name }]) => [
        pid,
        posixProcessRow(parent, terminalGroup, state, name)
      ])
    )
  )
}

async function readPosixProcesses(): Promise<Map<number, ProcessRow> | null> {
  const processes = await readPosixProcessesWithPs()
  return processes ?? (process.platform === 'linux' ? readLinuxProcessesFromProc() : null)
}

async function readWindowsProcesses(): Promise<Map<number, ProcessRow>> {
  const rows = await readWindowsProcessIdentityTableFresh()
  return new Map(
    rows.map((row) => {
      const name = row.name.toLowerCase()
      return [
        row.pid,
        {
          parent: row.ppid,
          name,
          isWork: !name.startsWith('orca-') && !WINDOWS_CONSOLE_HOSTS.has(name),
          startedAtMs: row.creationTimeMs
        }
      ]
    })
  )
}

/** Whether terminals or chat agents run under this daemon, judged without asking it. Its terminals
 *  live under a detached host that ends them once the daemon is gone. null when it can't be told. */
export async function daemonHostsWork(
  runtimeDir: string,
  daemonPid: number
): Promise<boolean | null> {
  try {
    const [hostPids, processes] = await Promise.all([
      readDetachedTerminalHostPids(runtimeDir),
      process.platform === 'win32' ? readWindowsProcesses() : readPosixProcesses()
    ])
    if (!processes?.has(daemonPid)) {
      return null
    }
    // A stale host record's pid may since belong to another program.
    const hosts = hostPids?.filter((pid) => processes.get(pid)?.name.startsWith('orca-terminal-h'))
    const children = childrenByParent([...processes].map(([pid, { parent }]) => [pid, parent]))
    const startedInOrder = (child: number, parent: number): boolean => {
      const childStart = processes.get(child)?.startedAtMs
      const parentStart = processes.get(parent)?.startedAtMs
      return childStart === undefined || parentStart === undefined || childStart >= parentStart
    }
    const hasWork = [daemonPid, ...(hosts ?? [])].some((root) =>
      descendants(children, root, startedInOrder).some((pid) => processes.get(pid)?.isWork)
    )
    return hasWork || (hosts ? false : null)
  } catch {
    return null
  }
}
