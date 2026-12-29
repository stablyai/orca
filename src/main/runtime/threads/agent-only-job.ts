import {
  isNamedAgentForeground,
  recognizeAgentProcessFromCommandLine
} from '#shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { commandExecutable } from '../../providers/foreground/agent-process'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import { readLocalPtyRootPid } from '../terminal/wait/launched-agent-foreground'

const nameOf = (command: string): string => commandExecutable(command).split('/').pop() ?? ''

/** A shell with only flags runs no script, so nothing is lost with it. Prompts leave such copies around. */
const isBareShell = ({ command }: ProcessTableRow): boolean =>
  isShellProcess(nameOf(command)) &&
  command
    .trim()
    .split(/\s+/)
    .slice(1)
    .every((word) => word.startsWith('-') && word !== '-c')

/**
 * Whether closing the terminal ends nothing but the agent, what it started and the shells around it. A close ends
 * every process of the terminal, also one whose own parent is gone.
 */
export function runsOnlyAgent(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  agent: string
): boolean {
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root?.tpgid || root.tpgid <= 0) {
    return false
  }
  const inTerminal = (row: ProcessTableRow): boolean => row.tpgid === root.tpgid
  const under = collectDescendantsFromIndex(index, rootPid)
  const all = new Map([...under, ...rows.filter(inTerminal)].map((row) => [row.pid, row]))
  all.delete(rootPid)
  const isAgent = ({ command }: ProcessTableRow): boolean =>
    recognizeAgentProcessFromCommandLine(command, { ownsForegroundGroup: () => true })?.agent ===
      agent || isNamedAgentForeground(nameOf(command), agent)
  // Without job control the shell shares its group with every job, so only the agent itself is in front.
  const sharesGroup = root.pgid === root.tpgid
  const front = [...all.values()].filter((row) => inTerminal(row) && row.pgid === root.tpgid)
  const agents = front.filter(isAgent)
  if (agents.length === 0) {
    return false
  }
  const expected = new Set<number>()
  const shells = new Set([rootPid])
  for (const { pid } of sharesGroup ? agents : front) {
    collectDescendantsFromIndex(index, pid).forEach((child) => expected.add(child.pid))
    expected.add(pid)
    for (let up = index.byPid.get(index.byPid.get(pid)?.ppid ?? 0); up && all.has(up.pid);) {
      expected.add(up.pid)
      shells.add(up.pid)
      up = index.byPid.get(up.ppid)
    }
  }
  // zsh prompts such as Pure keep a worker shell on a terminal of its own.
  for (const row of all.values()) {
    if (shells.has(row.ppid) && !inTerminal(row) && isBareShell(row)) {
      expected.add(row.pid)
      collectDescendantsFromIndex(index, row.pid).forEach((child) => expected.add(child.pid))
    }
  }
  return [...all.values()].every(
    (row) =>
      expected.has(row.pid) ||
      row.stat.startsWith('Z') ||
      isBareShell(row) ||
      nameOf(row.command).startsWith('gitstatusd')
  )
}

/**
 * Only this machine's own POSIX terminals can prove it: another host's processes are out of sight, and so are those
 * of a Windows terminal whose parent has gone.
 */
export async function isAgentOnlyJob(
  { ptyController }: Pick<PtyHost, 'ptyController'>,
  ptyId: string,
  agent: string
): Promise<boolean> {
  if (process.platform === 'win32') {
    return false
  }
  try {
    const rootPid = await readLocalPtyRootPid(ptyController, ptyId)
    return !!rootPid && runsOnlyAgent(await getFreshShellForegroundSnapshot(), rootPid, agent)
  } catch {
    return false
  }
}
