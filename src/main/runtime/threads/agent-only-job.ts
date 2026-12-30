import {
  isNamedAgentForeground,
  recognizeAgentProcessFromCommandLine
} from '#shared/agent-status/process/agent-process-recognition'
import { SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { commandExecutable } from '../../providers/foreground/agent-process'
import { goesOnAfterAgent } from '../terminal/input/terminal-command-paint-record'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import { readLocalPtyRootPid } from '../terminal/wait/launched-agent-foreground'

const nameOf = (command: string): string => commandExecutable(command).split('/').pop() ?? ''

/** The path of Orca's own startup file can hold spaces, which the process table does not quote. */
const withoutOptionValues = (command: string): string =>
  command
    .replace(/--(rcfile|init-file)[ =](.*?\/bash\/rcfile(?=\s|$)|\S+)/g, '')
    .replace(/\s[-+][oO]\s\S+/g, '')
    .trim()

/** A shell with only flags runs no script, so nothing is lost with it. Prompts leave such copies around. */
const isBareShell = ({ command }: ProcessTableRow): boolean =>
  isShellProcess(nameOf(command)) &&
  withoutOptionValues(command)
    .split(/\s+/)
    .slice(1)
    .every((word) => word.startsWith('-') && !/^-\w*[cs]\w*$/.test(word))

const PACKAGE_RUNNER = /^(p?npx|bunx|uvx|env|caffeinate)$/i
const PACKAGE_MANAGER = /^(npm|pnpm|yarn|bun|uv)$/i

/**
 * Runs one other program and ends with it. A script that started the agent can have more to do, whichever language
 * it is in, and so can `npm run`.
 */
function isLauncher({ command }: ProcessTableRow): boolean {
  const [program = '', ...rest] = command.trim().split(/\s+/)
  const isNode = /^(node|nodejs)$/.test(nameOf(program))
  const [script = '', ...words] = isNode ? rest : [program, ...rest]
  const name = nameOf(script).replace(/(-cli)?(\.[cm]?js)?$/i, '')
  return (
    PACKAGE_RUNNER.test(name) ||
    (PACKAGE_MANAGER.test(name) && /^(exec|x|dlx|tool)$/.test(words[0] ?? ''))
  )
}

/** Some shells wait for the one program they were given; `npx` starts an agent through one. */
const waitsForOne = ({ command }: ProcessTableRow, parent: ProcessTableRow | undefined): boolean =>
  isShellProcess(nameOf(command)) &&
  /^\S+ -c [^;&|\n]+$/.test(command.trim()) &&
  !!parent &&
  isLauncher(parent)

/** Orca's own shell that waits for setup. It then runs the launch command, which has one step only if known to. */
const waitsForSetup = ({ command }: ProcessTableRow): boolean =>
  isShellProcess(nameOf(command)) && command.includes(`$${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV}`)

/** A terminal's shell can be set to run a script or a list of commands and not a prompt. */
function runsGivenScript({ command }: ProcessTableRow): boolean {
  const name = nameOf(command)
  if (!isShellProcess(name)) {
    return false
  }
  if (/^(pwsh|powershell)/i.test(name)) {
    // Its options can be shortened at will, so only the known ones of a prompt pass.
    const rest = command
      .replace(/\s-(NoLogo|NoProfile|Login|Interactive)\b/gi, '')
      .replace(/\s-NoExit(\s-EncodedCommand\s\S+)?/i, '')
    return /\s\S/.test(rest.trim())
  }
  if (name === 'fish' && /\s-[a-z]*C|\s--init-command/.test(command)) {
    // Orca starts fish with commands of its own; anyone else's can start an agent and go on.
    return !command.includes('__orca_')
  }
  for (const word of withoutOptionValues(command).split(/\s+/).slice(1)) {
    if (!word.startsWith('-') || /^-\w*c$/.test(word)) {
      return true
    }
  }
  return false
}

/**
 * Whether closing the terminal ends nothing but the agent, what it started and the shells around it. A close ends
 * every process of the terminal, also one whose own parent is gone.
 */
export function runsOnlyAgent(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  agent: string,
  /** What Orca started it with, where that is known. */
  launchCommand?: string
): boolean {
  if (launchCommand !== undefined && goesOnAfterAgent(launchCommand)) {
    return false
  }
  const index = getProcessTableIndex(rows)
  const root = index.byPid.get(rootPid)
  if (!root?.tpgid || root.tpgid <= 0 || runsGivenScript(root)) {
    return false
  }
  const inTerminal = (row: ProcessTableRow): boolean => row.tpgid === root.tpgid
  const under = collectDescendantsFromIndex(index, rootPid)
  const all = new Map([...under, ...rows.filter(inTerminal)].map((row) => [row.pid, row]))
  all.delete(rootPid)
  // A shell script named after the agent is a wrapper: it would not still be there with nothing more to do.
  const isAgent = ({ command }: ProcessTableRow): boolean =>
    !isShellProcess(nameOf(command)) &&
    (recognizeAgentProcessFromCommandLine(command, { ownsForegroundGroup: () => true })?.agent ===
      agent ||
      isNamedAgentForeground(nameOf(command), agent))
  const startsAgent = (row: ProcessTableRow, started: ProcessTableRow): boolean =>
    isAgent(row) ||
    // One in the agent's own job runs a list of commands: `(claude; make)`.
    (isBareShell(row) && row.pgid !== started.pgid) ||
    (row.pgid === started.pgid &&
      (isLauncher(row) ||
        waitsForOne(row, index.byPid.get(row.ppid)) ||
        (launchCommand !== undefined && waitsForSetup(row))))
  const agents = [...all.values()].filter(
    (row) => inTerminal(row) && row.pgid === root.tpgid && isAgent(row)
  )
  if (agents.length === 0) {
    return false
  }
  const expected = new Set<number>()
  const shells = new Set([rootPid])
  for (const agentRow of agents) {
    collectDescendantsFromIndex(index, agentRow.pid).forEach(({ pid }) => expected.add(pid))
    // Its launcher and the shells around it, but not an editor whose shell it runs in.
    let up: ProcessTableRow | undefined = agentRow
    while (up && all.has(up.pid) && startsAgent(up, agentRow)) {
      expected.add(up.pid)
      shells.add(up.pid)
      up = index.byPid.get(up.ppid)
    }
  }
  // zsh prompts such as Pure keep a worker shell on a terminal of its own.
  for (const row of all.values()) {
    const isZsh = isBareShell(row) && nameOf(row.command) === 'zsh'
    if (shells.has(row.ppid) && !inTerminal(row) && isZsh) {
      expected.add(row.pid)
      collectDescendantsFromIndex(index, row.pid).forEach((child) => expected.add(child.pid))
    }
  }
  return [...all.values()].every(
    (row) =>
      expected.has(row.pid) ||
      row.stat.startsWith('Z') ||
      (isBareShell(row) && row.pgid !== root.tpgid) ||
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
  agent: string,
  launchCommand?: string
): Promise<boolean> {
  if (process.platform === 'win32') {
    return false
  }
  try {
    const rootPid = await readLocalPtyRootPid(ptyController, ptyId)
    return (
      !!rootPid &&
      runsOnlyAgent(await getFreshShellForegroundSnapshot(), rootPid, agent, launchCommand)
    )
  } catch {
    return false
  }
}
