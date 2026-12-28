import { runProcess } from '@orca/process-host'
import { childrenByParent, descendants } from '#shared/process-observation/tables/process-tree-walk'
import { readDetachedTerminalHostPids } from '../../pty/rust-pty-host/rust-pty-host-pid-files'
import { readWindowsProcessIdentityTableFresh } from '../../windows/windows-process-table'

const PS_TIMEOUT_MS = 5_000
const PS_MAX_OUTPUT_BYTES = 64 * 1024 * 1024
// One -o per column: old procps reads a comma list as one column's title.
const PS_COLUMNS = ['pid=', 'ppid=', 'tpgid=', 'stat=', 'comm='].flatMap((column) => ['-o', column])
const WINDOWS_CONSOLE_HOSTS = new Set(['conhost.exe', 'openconsole.exe'])

type ProcessRow = {
  parent: number
  name: string
  /** A terminal's shell or a chat agent, rather than one of the daemon's own helpers. */
  isWork: boolean
  startedAtMs?: number
}

async function readPosixProcesses(): Promise<Map<number, ProcessRow> | null> {
  // Every user's processes: macOS terminals start under a root-owned `login`.
  const result = await runProcess({
    program: 'ps',
    args: ['-A', ...PS_COLUMNS],
    timeoutMs: PS_TIMEOUT_MS,
    maxOutputBytes: PS_MAX_OUTPUT_BYTES,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
  })
  if (result.timedOut || result.outputTruncated || result.code !== 0) {
    return null
  }
  const processes = new Map<number, ProcessRow>()
  for (const line of result.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*?)\s*$/.exec(line)
    if (!match) {
      continue
    }
    const name = match[5]!.slice(match[5]!.lastIndexOf('/') + 1)
    const hasTerminal = Number(match[3]) > 0
    processes.set(Number(match[1]), {
      parent: Number(match[2]),
      name,
      // Linux keeps 15 characters of a name, so `orca-provider-exec` reads `orca-provider-e`.
      isWork: !match[4]!.startsWith('Z') && (hasTerminal || name.startsWith('orca-provider-e'))
    })
  }
  return processes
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
