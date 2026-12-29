import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { readWindowsProcessTableFresh } from '../../windows/windows-process-table'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'

type Row = Pick<ProcessTableRow, 'pid' | 'ppid' | 'pgid' | 'tpgid' | 'command'> & { stat?: string }

/** Windows gives a console program its own host process. */
const CONSOLE_HOST = /(^|[\\/])(conhost|openconsole)\.exe\b/i

/** Under the terminal's shell there is the agent, what it started, and the shells around it: no job beside them. */
export function runsOnlyAgent(rows: readonly Row[], rootPid: number, agent: string): boolean {
  const index = getProcessTableIndex(rows)
  const tree = collectDescendantsFromIndex(index, rootPid)
  // The terminal's own front job: a background one can hold a terminal of its own, with its own front.
  const frontGroup = index.byPid.get(rootPid)?.tpgid
  const front = tree.filter(({ pgid, command }) =>
    frontGroup === undefined
      ? recognizeAgentProcessFromCommandLine(command)?.agent === agent
      : pgid === frontGroup
  )
  const belongs = new Set<number>()
  for (const { pid } of front) {
    collectDescendantsFromIndex(index, pid).forEach((child) => belongs.add(child.pid))
    let up = index.byPid.get(pid)
    while (up && up.pid !== rootPid && !belongs.has(up.pid)) {
      belongs.add(up.pid)
      up = index.byPid.get(up.ppid)
    }
  }
  return (
    front.length > 0 &&
    tree.every(
      ({ pid, stat, command }) =>
        belongs.has(pid) || stat?.startsWith('Z') || CONSOLE_HOST.test(command)
    )
  )
}

/** Only this machine's own terminals can be read; another host's never prove it. */
export async function isAgentOnlyJob(
  ptyHost: Pick<PtyHost, 'ptyController'>,
  ptyId: string,
  agent: string
): Promise<boolean> {
  try {
    const local = await ptyHost.ptyController?.listProcesses?.(LOCAL_EXECUTION_HOST_ID)
    const rootPid = local?.find(({ id }) => id === ptyId)?.rootProcessId
    if (!rootPid) {
      return false
    }
    const rows =
      process.platform === 'win32'
        ? (await readWindowsProcessTableFresh()).map(({ pid, ppid, name, command }) => ({
            pid,
            ppid,
            command: command || name
          }))
        : await getFreshShellForegroundSnapshot()
    return runsOnlyAgent(rows, rootPid, agent)
  } catch {
    return false
  }
}
