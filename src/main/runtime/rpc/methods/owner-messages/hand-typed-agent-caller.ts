// An agent with no launch Orca can confirm: typed by hand into an Orca terminal, or launched before an Orca
// restart that left its launch unprovable. It may still write to its owner when the calling `orca` process
// runs under that agent, and the agent is in front of the pane the call names. It is known afterwards by
// that agent process (its id and start), so a later agent in the same terminal is someone else.
import { createHash } from 'node:crypto'
import type { AgentProcessObservation } from '#shared/agent-status/process/agent-process-presence-probe'
import {
  GENERIC_PROCESS_NAME_AGENTS,
  recognizeAgentProcessFromCommandLine
} from '#shared/agent-status/process/agent-process-recognition'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import { AGENT_PROCESS_MARK_PREFIX } from '../../../orchestration/terminal-authority/asking-agent-confirmation'
import { readLocalPtyRootPid } from '../../../terminal/wait/launched-agent-foreground'
import { readHostAgentProcess } from '../../../../agent-hooks/server/exits/windows-hook-agent-process'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'

export type ReadProcessTable = () => Promise<readonly ProcessTableRow[]>
/** One process's start, so a later process that reuses its id is told apart. */
export type ReadAgentProcess = (pid: number) => Promise<AgentProcessObservation>

/** The pane of a call proved by its agent process, the terminal process, and that agent's mark. */
export type HandTypedAgent = { paneKey: string; processIncarnation: string; agentMark: string }

const MAX_ANCESTRY_DEPTH = 64

function agentOf(row: ProcessTableRow): string | null {
  // Hidden argv or a zombie proves nothing about who runs there; nor does a name ordinary tools share, such
  // as the `orca` launcher itself.
  if (unreadableArgvName(row.command) !== null || row.stat?.includes('Z')) {
    return null
  }
  const recognized = recognizeAgentProcessFromCommandLine(row.command)
  return recognized && !GENERIC_PROCESS_NAME_AGENTS.has(recognized.agent) ? recognized.agent : null
}

/** Names one agent process by its pid, start and kind, which a change of its title cannot alter. */
function agentMarkOf(pid: number, startTime: string, agent: string): string {
  const digest = createHash('sha256').update(`${pid}\u0000${startTime}\u0000${agent}`).digest('hex')
  return `${AGENT_PROCESS_MARK_PREFIX}${digest}`
}

/** The start of a running agent process; null when it is gone, a zombie or unreadable. */
async function liveStartOf(readProcess: ReadAgentProcess, pid: number): Promise<string | null> {
  const observed = await readProcess(pid).catch(() => null)
  return observed?.verdict === 'live' && !observed.zombie ? observed.startTime : null
}

type PaneAgent = { pid: number; agent: string }

/**
 * The nearest recognized agent above `callerPid` in the terminal's foreground process group, when that
 * agent descends from the terminal's root process; else null. A plain shell, a process that only
 * inherited the pane's variables, and an agent in another pane all fail; so does a read missing any link.
 */
export function paneAgentAboveCaller(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  callerPid: number
): PaneAgent | null {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const foregroundGroup = byPid.get(rootPid)?.tpgid
  if (foregroundGroup === undefined || foregroundGroup <= 0 || callerPid === rootPid) {
    return null
  }
  let found: PaneAgent | null = null
  let current = byPid.get(callerPid)
  const seen = new Set<number>()
  for (let depth = 0; current && depth < MAX_ANCESTRY_DEPTH; depth += 1) {
    if (seen.has(current.pid)) {
      return null
    }
    seen.add(current.pid)
    const parent = byPid.get(current.ppid)
    if (!parent) {
      return null
    }
    const agent = parent.pgid === foregroundGroup ? agentOf(parent) : null
    if (agent && found === null) {
      found = { pid: parent.pid, agent }
    }
    // The root itself can be the agent: a shell that ran `exec claude`.
    if (parent.pid === rootPid) {
      return found
    }
    current = parent
  }
  return null
}

/** Whether the agent process `agentMark` names still runs as, or under, the terminal's root process;
 *  undefined when a process there cannot be read, which could be that agent. */
async function agentRunsUnder(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  agentMark: string,
  readProcess: ReadAgentProcess
): Promise<boolean | undefined> {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  if (!byPid.has(rootPid)) {
    return undefined
  }
  const isUnderRoot = (row: ProcessTableRow): boolean => {
    let current: ProcessTableRow | undefined = row
    for (let depth = 0; current && depth < MAX_ANCESTRY_DEPTH; depth += 1) {
      if (current.pid === rootPid) {
        return true
      }
      current = byPid.get(current.ppid)
    }
    return false
  }
  let unreadable = false
  for (const row of rows) {
    const agent = agentOf(row)
    if (agent && isUnderRoot(row)) {
      const observed = await readProcess(row.pid).catch(() => null)
      // A zombie, even with the asker's start, is that asker ended.
      if (observed?.verdict === 'live') {
        if (!observed.zombie && agentMarkOf(row.pid, observed.startTime, agent) === agentMark) {
          return true
        }
      } else if (observed?.verdict !== 'exited') {
        unreadable = true
      }
    }
    unreadable ||=
      unreadableArgvName(row.command) !== null && !row.stat?.includes('Z') && isUnderRoot(row)
  }
  return unreadable ? undefined : false
}

/** The local terminal a handle names; null for any other. */
function localTerminal(runtime: OrcaRuntimeService, terminalHandle: string) {
  const authority = runtime.parts.orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  if (
    !authority?.ptyId ||
    !authority.processIncarnation ||
    !authority.paneKey ||
    authority.hostScope.kind !== 'local'
  ) {
    return null
  }
  const { ptyId, processIncarnation, paneKey } = authority
  return { ptyId, processIncarnation, paneKey }
}

/** The agent behind a call whose launch Orca cannot confirm, or null. POSIX only: Windows cannot prove an
 *  agent in front. A launch token that failed changes nothing here: the process proof stands on its own. */
export async function handTypedAgentPane(
  {
    runtime,
    caller,
    orchestrationCompatibilityEvidence: evidence
  }: Pick<RpcContext, 'runtime' | 'caller' | 'orchestrationCompatibilityEvidence'>,
  callerPid: number | undefined,
  readProcessTable: ReadProcessTable = getFreshShellForegroundSnapshot,
  readProcess: ReadAgentProcess = readHostAgentProcess
): Promise<HandTypedAgent | null> {
  const terminalHandle = evidence?.terminalHandle?.trim() ?? ''
  const paneKey = evidence?.paneKey?.trim() ?? ''
  if (
    process.platform === 'win32' ||
    caller?.kind !== 'local-cli' ||
    !callerPid ||
    !terminalHandle ||
    !paneKey ||
    // A WSL or SSH stamp needs verification this path lacks.
    evidence?.host !== undefined
  ) {
    return null
  }
  const terminal = localTerminal(runtime, terminalHandle)
  // A pane moved to another tab keeps its leaf.
  if (!terminal || !isEquivalentPaneKey(terminal.paneKey, paneKey)) {
    return null
  }
  let agentMark: string | null = null
  try {
    const rootPid = await readLocalPtyRootPid(runtime.parts.ptyHost.ptyController, terminal.ptyId)
    const found = rootPid
      ? paneAgentAboveCaller(await readProcessTable(), rootPid, callerPid)
      : null
    const startTime = found ? await liveStartOf(readProcess, found.pid) : null
    agentMark = found && startTime ? agentMarkOf(found.pid, startTime, found.agent) : null
  } catch {
    return null
  }
  // The terminal may have been replaced while its processes were read.
  const current = runtime.parts.orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  return agentMark &&
    current?.processIncarnation === terminal.processIncarnation &&
    current.paneKey === terminal.paneKey
    ? { paneKey: terminal.paneKey, processIncarnation: terminal.processIncarnation, agentMark }
    : null
}

/** Whether the agent process that asked from `paneKey` still runs in that same terminal process;
 *  undefined when Orca cannot tell now. */
export async function handTypedAgentStillRuns(
  runtime: OrcaRuntimeService,
  asker: { paneKey: string; processIncarnation: string; agentMark: string },
  readProcessTable: ReadProcessTable = getFreshShellForegroundSnapshot,
  readProcess: ReadAgentProcess = readHostAgentProcess
): Promise<boolean | undefined> {
  const handle = runtime.parts.records.getTerminalHandleForPaneKey(asker.paneKey)
  const terminal = handle ? localTerminal(runtime, handle) : null
  if (!terminal) {
    return undefined
  }
  if (terminal.processIncarnation !== asker.processIncarnation) {
    return false
  }
  try {
    const rootPid = await readLocalPtyRootPid(runtime.parts.ptyHost.ptyController, terminal.ptyId)
    return rootPid === undefined
      ? undefined
      : await agentRunsUnder(await readProcessTable(), rootPid, asker.agentMark, readProcess)
  } catch {
    return undefined
  }
}
