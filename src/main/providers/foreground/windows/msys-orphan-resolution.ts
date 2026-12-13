import type { IPty } from 'node-pty'
import { isMsysExecShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import {
  readPaneConsoleProcessIds,
  readWindowsConsoleAttachedProcessIds,
  type ReadConsoleProcessIds
} from './console-attached-processes'
import type { WindowsPaneProcessInventory, WindowsProcessCandidate } from './process-rows'
import { readWindowsPtyJobProcessIdsAsync } from './pty-job-membership'

export type WindowsPaneConsoleCandidateResult =
  | { available: false }
  | {
      available: true
      candidates: WindowsProcessCandidate[]
      filteredCandidates: WindowsProcessCandidate[]
      hasRecognizedCandidate: boolean
    }

function mergeUniqueCandidates(
  base: WindowsProcessCandidate[],
  extras: readonly WindowsProcessCandidate[]
): WindowsProcessCandidate[] {
  if (extras.length === 0) {
    return base
  }
  const knownPids = new Set(base.map((candidate) => candidate.pid))
  const added = extras.filter((candidate) => !knownPids.has(candidate.pid))
  return added.length === 0 ? base : [...base, ...added].sort((a, b) => b.depth - a.depth)
}

/** Merge job/console orphans for live panes (e.g. MSYS exec children whose Win32 parent exited)
 * and verify console attachment before ambiguity checks so detached agents cannot claim the pane. */
export async function resolveWindowsPaneConsoleCandidates(args: {
  shellPid: number
  inventory: WindowsPaneProcessInventory
  fallbackProcess: string
  jobProcessIds?: ReadonlySet<number> | null
  readConsole?: ReadConsoleProcessIds
  hasRecognized: (candidates: readonly WindowsProcessCandidate[]) => boolean
  isAgentCandidate: (candidate: WindowsProcessCandidate) => boolean
}): Promise<WindowsPaneConsoleCandidateResult> {
  const { shellPid, inventory, fallbackProcess, jobProcessIds, readConsole } = args
  const jobOrphans =
    !inventory.rootExited && jobProcessIds && readConsole && inventory.collectOrphans
      ? inventory.collectOrphans(jobProcessIds)
      : []
  let candidates = mergeUniqueCandidates(inventory.candidates, jobOrphans)
  let hasRecognizedCandidate = args.hasRecognized(candidates)
  let filteredCandidates = candidates
  let consoleProcessIds: ReadonlySet<number> | null = null
  if (hasRecognizedCandidate && readConsole) {
    // Job membership retains detached descendants; only console attachment can exclude their byte authority.
    consoleProcessIds = await readPaneConsoleProcessIds(
      shellPid,
      candidates === inventory.candidates ? inventory : { ...inventory, candidates },
      args.isAgentCandidate,
      readConsole
    )
    if (!consoleProcessIds) {
      return { available: false }
    }
    filteredCandidates = candidates.filter((candidate) => consoleProcessIds!.has(candidate.pid))
  }
  // MSYS exec replaces its fork stub with a new Win32 process, breaking ppid ancestry while keeping the pane console.
  if (
    !inventory.rootExited &&
    readConsole &&
    inventory.collectOrphans &&
    !args.hasRecognized(filteredCandidates)
  ) {
    const rootIsMsys = isMsysExecShellProcess(inventory.rootName ?? '')
    const hasMsysDescendant = inventory.candidates.some((c) => isMsysExecShellProcess(c.name))
    // Skip a console fork when an MSYS root's inescapable job already proved no agent orphan exists.
    const needConsoleRead =
      consoleProcessIds === null &&
      (jobProcessIds == null
        ? rootIsMsys || isMsysExecShellProcess(fallbackProcess) || hasMsysDescendant
        : !rootIsMsys && hasMsysDescendant)
    if (needConsoleRead) {
      consoleProcessIds = await readConsole(shellPid)
      if (!consoleProcessIds) {
        return { available: false }
      }
    }
    if (consoleProcessIds) {
      const consoleOrphans = inventory.collectOrphans(consoleProcessIds)
      if (consoleOrphans.length > 0) {
        candidates = mergeUniqueCandidates(candidates, consoleOrphans)
        filteredCandidates = candidates.filter((candidate) => consoleProcessIds!.has(candidate.pid))
        hasRecognizedCandidate = hasRecognizedCandidate || args.hasRecognized(candidates)
      }
    }
  }
  return { available: true, candidates, filteredCandidates, hasRecognizedCandidate }
}

/** Supply job + console-verification options during periodic MSYS polls without adding idle forks. */
export async function readWindowsMsysPollOrphanOptions(
  proc: IPty,
  fallbackProcess: string | null
): Promise<{
  jobProcessIds?: ReadonlySet<number>
  readWindowsConsoleAttachedProcessIds?: ReadConsoleProcessIds
}> {
  if (
    process.platform !== 'win32' ||
    fallbackProcess === null ||
    !isMsysExecShellProcess(fallbackProcess)
  ) {
    return {}
  }
  const jobProcessIds = await readWindowsPtyJobProcessIdsAsync(proc).catch(() => null)
  return jobProcessIds != null ? { jobProcessIds, readWindowsConsoleAttachedProcessIds } : {}
}
