// An agent the owner typed into an Orca terminal has no launch token. It may still write to its owner when
// the calling `orca` process runs under that agent, and the agent is in front of the pane the call names.
import { GENERIC_PROCESS_NAME_AGENTS } from '#shared/agent-status/process/agent-process-recognition'
import { recognizeForegroundCandidates } from '#shared/agent-status/process/foreground-process-selection'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import { childrenByParent, descendants } from '#shared/process-observation/tables/process-tree-walk'
import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import { readLocalPtyRootPid } from '../../../terminal/wait/launched-agent-foreground'
import type { RpcContext } from '../../core'

export type ReadProcessTable = () => Promise<readonly ProcessTableRow[]>

const MAX_ANCESTRY_DEPTH = 64

// Hidden argv or a zombie proves nothing about who runs there; nor does a name ordinary tools share, such
// as the `orca` launcher itself. The foreground recognizer also proves a native Claude's versioned binary,
// over the pane's own tree: Orca's processes above the root hold no terminal and would refute its claim.
function foregroundAgentPids(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  foregroundGroup: number
): ReadonlySet<number> {
  const below = new Set(
    descendants(childrenByParent(rows.map((row) => [row.pid, row.ppid])), rootPid)
  )
  const pane = rows.filter((row) => row.pid === rootPid || below.has(row.pid))
  const group = pane.filter((row) => row.pgid === foregroundGroup)
  return new Set(
    recognizeForegroundCandidates(group, pane)
      .filter(
        ({ candidate, recognized }) =>
          unreadableArgvName(candidate.command) === null &&
          !candidate.stat.includes('Z') &&
          !GENERIC_PROCESS_NAME_AGENTS.has(recognized.agent)
      )
      .map(({ candidate }) => candidate.pid)
  )
}

/**
 * Whether `callerPid` descends from a recognized agent in the terminal's foreground process group, and that
 * agent from the terminal's root process. A plain shell, a process that only inherited the pane's variables,
 * and an agent in another pane all fail; so does a read that is missing any link.
 */
export function callerRunsUnderPaneAgent(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  callerPid: number
): boolean {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const foregroundGroup = byPid.get(rootPid)?.tpgid
  if (foregroundGroup === undefined || foregroundGroup <= 0 || callerPid === rootPid) {
    return false
  }
  let agentPids: ReadonlySet<number> | undefined
  let agentAbove = false
  let current = byPid.get(callerPid)
  const seen = new Set<number>()
  for (let depth = 0; current && depth < MAX_ANCESTRY_DEPTH; depth += 1) {
    if (seen.has(current.pid)) {
      return false
    }
    seen.add(current.pid)
    const parent = byPid.get(current.ppid)
    if (!parent) {
      return false
    }
    if (
      parent.pgid === foregroundGroup &&
      (agentPids ??= foregroundAgentPids(rows, rootPid, foregroundGroup)).has(parent.pid)
    ) {
      agentAbove = true
    }
    // The root itself can be the agent: a shell that ran `exec claude`.
    if (parent.pid === rootPid) {
      return agentAbove
    }
    current = parent
  }
  return false
}

/** The pane of a hand-typed agent's call, or null. POSIX only: Windows cannot prove an agent in front. */
export async function handTypedAgentPane(
  { runtime, caller, orchestrationCompatibilityEvidence: evidence }: RpcContext,
  callerPid: number | undefined,
  readProcessTable: ReadProcessTable = getFreshShellForegroundSnapshot
): Promise<string | null> {
  const terminalHandle = evidence?.terminalHandle?.trim() ?? ''
  const paneKey = evidence?.paneKey?.trim() ?? ''
  if (
    process.platform === 'win32' ||
    caller?.kind !== 'local-cli' ||
    !callerPid ||
    !terminalHandle ||
    !paneKey ||
    // A presented launch token already failed; a WSL or SSH stamp needs verification this path lacks.
    evidence?.launchToken !== undefined ||
    evidence?.host !== undefined
  ) {
    return null
  }
  const authority = runtime.parts.orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  if (
    !authority?.ptyId ||
    !authority.processIncarnation ||
    !authority.paneKey ||
    // A pane moved to another tab keeps its leaf.
    !isEquivalentPaneKey(authority.paneKey, paneKey) ||
    authority.hostScope.kind !== 'local'
  ) {
    return null
  }
  try {
    const rootPid = await readLocalPtyRootPid(runtime.parts.ptyHost.ptyController, authority.ptyId)
    if (!rootPid || !callerRunsUnderPaneAgent(await readProcessTable(), rootPid, callerPid)) {
      return null
    }
  } catch {
    return null
  }
  // The terminal may have been replaced while its processes were read.
  const current = runtime.parts.orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  return current?.processIncarnation === authority.processIncarnation &&
    current.paneKey === authority.paneKey
    ? authority.paneKey
    : null
}
