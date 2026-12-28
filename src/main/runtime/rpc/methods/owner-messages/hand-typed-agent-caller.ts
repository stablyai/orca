// An agent with no launch Orca can confirm: typed by hand into an Orca terminal, or launched before an Orca
// restart that left its launch unprovable. It may still write to its owner when the calling `orca` process
// runs under that agent, and the agent is in front of the pane the call names. It is known afterwards by
// that agent process, so a later agent in the same terminal is someone else.
import { createHash } from 'node:crypto'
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
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'

export type ReadProcessTable = () => Promise<readonly ProcessTableRow[]>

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

/** Names one agent process by its pid and kind, which a change of its title cannot alter. */
function agentMarkOf(row: ProcessTableRow, agent: string): string {
  const digest = createHash('sha256').update(`${row.pid}\u0000${agent}`).digest('hex')
  return `${AGENT_PROCESS_MARK_PREFIX}${digest}`
}

/**
 * The mark of the nearest recognized agent above `callerPid` in the terminal's foreground process group,
 * when that agent descends from the terminal's root process; else null. A plain shell, a process that only
 * inherited the pane's variables, and an agent in another pane all fail; so does a read missing any link.
 */
export function paneAgentAboveCaller(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  callerPid: number
): string | null {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const foregroundGroup = byPid.get(rootPid)?.tpgid
  if (foregroundGroup === undefined || foregroundGroup <= 0 || callerPid === rootPid) {
    return null
  }
  let mark: string | null = null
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
    if (agent && mark === null) {
      mark = agentMarkOf(parent, agent)
    }
    // The root itself can be the agent: a shell that ran `exec claude`.
    if (parent.pid === rootPid) {
      return mark
    }
    current = parent
  }
  return null
}

/** Whether the agent process `agentMark` names still runs as, or under, the terminal's root process;
 *  undefined when a process there cannot be read, which could be that agent. */
function agentRunsUnder(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  agentMark: string
): boolean | undefined {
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
    if (agent && agentMarkOf(row, agent) === agentMark && isUnderRoot(row)) {
      return true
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
  readProcessTable: ReadProcessTable = getFreshShellForegroundSnapshot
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
  let agentMark: string | null
  try {
    const rootPid = await readLocalPtyRootPid(runtime.parts.ptyHost.ptyController, terminal.ptyId)
    agentMark = rootPid ? paneAgentAboveCaller(await readProcessTable(), rootPid, callerPid) : null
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
  readProcessTable: ReadProcessTable = getFreshShellForegroundSnapshot
): Promise<boolean | undefined> {
  const handle = runtime.getTerminalHandleForPaneKey(asker.paneKey)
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
      : agentRunsUnder(await readProcessTable(), rootPid, asker.agentMark)
  } catch {
    return undefined
  }
}
