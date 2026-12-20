import {
  isAgentForegroundWrapperProcess,
  isExpectedAgentProcess,
  recognizeAgentProcess,
  recognizeAgentProcessFromCommandLine,
  type RecognizedAgentProcess
} from '../../../../shared/agent-status/process/agent-process-recognition'
import {
  resolveOuterWrapperForegroundIdentity,
  shouldInspectOuterWrapperForegroundProcess
} from '../../../../shared/agent-status/process/foreground-wrapper-agent'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import { readPaneConsoleProcessIds, type ReadConsoleProcessIds } from './console-attached-processes'
import { candidateMatchesContextPath, normalizeContextPaths } from './context-path-match'
import { withoutPiShellToolChildren } from './pi-shell-tool-children'
import {
  queryWindowsPaneProcessInventory,
  type WindowsProcessCandidate,
  type WindowsProcessRow
} from './process-rows'
import { collectWindowsForegroundCommandLines } from './agent-command-line'

export type AgentForegroundResolutionOptions = {
  contextPaths?: readonly string[]
  /** Require a Windows process-table scan started after this request. */
  fresh?: boolean
  /** Force confirmation scans even when node-pty reports a recognized name. */
  forceProcessScan?: boolean
  /** Lazily proves which global descendants still belong to this ConPTY, attached through `memberPid`. */
  readWindowsConsoleAttachedProcessIds?: ReadConsoleProcessIds
  /** When the pane was spawned; without it an exited root's orphans cannot be tied to the pane. */
  paneSpawnedAtMs?: number
  /** A contradictory full-table command line proves cached anchor PID reuse. */
  anchorProcessId?: number
  /** The cached agent name the anchor pid is supposed to prove. */
  anchorProcessName?: string
  /** Opt-in: include bounded kernel command line for the resolved foreground anchor. */
  includeCommandLines?: boolean
}

export type WindowsAgentForegroundResolution = {
  available: boolean
  processName: string | null
  /** Unambiguous recognized-name anchor; use the outer wrapper PID so embedded-child restarts do not imply exit. */
  processId?: number
  /** The anchor's creation time, so a later check can tell it from a process that reused its pid. */
  processCreationTimeMs?: number
  /** Observed kernel command lines of console-attached candidates matching the foreground identity. */
  commandLines?: readonly string[]
  /** True when the scan proves `anchorProcessId` no longer holds the cached agent: a non-agent reused it, or it left an exited root's console. */
  anchorPidForeign?: boolean
}

type WindowsForegroundIdentity = {
  processName: string | null
  processId?: number
}

export function shouldInspectWindowsAgentForeground(fallbackProcess: string): boolean {
  const recognized = recognizeAgentProcess(fallbackProcess)
  return (
    isAgentForegroundWrapperProcess(fallbackProcess) ||
    isShellProcess(fallbackProcess) ||
    (recognized !== null && shouldInspectOuterWrapperForegroundProcess(recognized))
  )
}

export async function resolveWindowsAgentForegroundProcessWithAvailability(
  shellPid: number,
  fallbackProcess: string,
  options: AgentForegroundResolutionOptions
): Promise<WindowsAgentForegroundResolution> {
  const inventory = await queryWindowsPaneProcessInventory(shellPid, options)
  if (!inventory) {
    return { available: false, processName: null }
  }
  const candidates = inventory.candidates
  // Filter console membership before ambiguity checks so detached agents cannot suppress the attached input owner.
  const hasRecognizedCandidate = windowsCandidatesContainRecognizedAgent(
    candidates,
    fallbackProcess,
    options.contextPaths
  )
  let filteredCandidates = candidates
  const readConsole = options.readWindowsConsoleAttachedProcessIds
  if (hasRecognizedCandidate && readConsole) {
    // Job membership retains detached descendants; only console attachment can exclude their byte authority.
    const consoleProcessIds = await readPaneConsoleProcessIds(
      shellPid,
      inventory,
      (candidate) => recognizeWindowsProcessCandidate(candidate) !== null,
      readConsole
    )
    if (!consoleProcessIds) {
      return { available: false, processName: null }
    }
    filteredCandidates = candidates.filter((candidate) => consoleProcessIds.has(candidate.pid))
  }
  // Orphaned job members can hold recycled PIDs outside the descendant walk; inspect the full-table anchor.
  const anchorRow = inventory.anchorRow
  const anchorRecognized = anchorRow === null ? null : recognizeWindowsProcessCandidate(anchorRow)
  const anchorPidForeign =
    anchorRow !== null &&
    (anchorRecognized !== null
      ? // A recognized row is foreign when it names a DIFFERENT agent.
        options.anchorProcessName !== undefined &&
        anchorRecognized.processName !== options.anchorProcessName
      : // Query-denied command === name is inconclusive, never foreign proof.
        anchorRow.command !== anchorRow.name)
  const identity = resolveWindowsForegroundIdentity(
    filteredCandidates,
    fallbackProcess,
    options.contextPaths
  )
  if (inventory.rootExited && (identity.processName === null || !readConsole)) {
    // Orphans prove an agent, never a shell; a gone anchor or a console read without one proves the agent exited.
    const anchorGone =
      options.anchorProcessId !== undefined && (anchorRow === null || anchorPidForeign)
    const agentExited =
      readConsole !== undefined &&
      (anchorGone ||
        (hasRecognizedCandidate &&
          !windowsCandidatesContainRecognizedAgent(
            filteredCandidates,
            fallbackProcess,
            options.contextPaths
          )))
    return agentExited
      ? {
          available: true,
          processName: null,
          ...(options.anchorProcessId !== undefined ? { anchorPidForeign: true } : {})
        }
      : { available: false, processName: null }
  }
  const processCreationTimeMs =
    identity.processId === undefined
      ? undefined
      : candidates.find((candidate) => candidate.pid === identity.processId)?.creationTimeMs
  const commandLines =
    options.includeCommandLines === true
      ? collectWindowsForegroundCommandLines(filteredCandidates, identity)
      : undefined
  return {
    available: true,
    ...identity,
    ...(processCreationTimeMs !== undefined ? { processCreationTimeMs } : {}),
    ...(commandLines ? { commandLines } : {}),
    ...(anchorPidForeign ? { anchorPidForeign: true } : {})
  }
}

function windowsCandidatesContainRecognizedAgent(
  candidates: readonly WindowsProcessCandidate[],
  fallbackProcess: string,
  contextPaths: readonly string[] | undefined
): boolean {
  if (isShellProcess(fallbackProcess)) {
    return createRecognizedWindowsProcessCandidates(candidates, contextPaths).length > 0
  }
  return candidates
    .filter((candidate) => windowsCandidateMatchesFallbackWrapper(candidate, fallbackProcess))
    .some((candidate) => recognizeWindowsProcessCandidate(candidate) !== null)
}

export function resolveWindowsForegroundIdentity(
  candidates: readonly WindowsProcessCandidate[],
  fallbackProcess: string,
  contextPaths: readonly string[] | undefined
): WindowsForegroundIdentity {
  if (isShellProcess(fallbackProcess)) {
    return resolveShellForegroundProcessFromWindowsCandidates(candidates, contextPaths)
  }
  const wrapperCandidates = candidates.filter((candidate) =>
    windowsCandidateMatchesFallbackWrapper(candidate, fallbackProcess)
  )
  if (wrapperCandidates.length !== 1) {
    return resolveWrapperForegroundProcessFromWindowsCandidates(
      wrapperCandidates,
      candidates,
      contextPaths
    )
  }
  const [candidate] = wrapperCandidates
  const recognized = recognizeWindowsProcessCandidate(candidate)
  if (recognized) {
    return resolveOuterWrapperForegroundIdentity(recognized, candidate, candidates)
  }
  return { processName: null }
}

function resolveShellForegroundProcessFromWindowsCandidates(
  candidates: readonly WindowsProcessCandidate[],
  contextPaths: readonly string[] | undefined
): WindowsForegroundIdentity {
  const recognizedCandidates = withoutPiShellToolChildren(
    createRecognizedWindowsProcessCandidates(candidates, contextPaths),
    candidates
  )
  const contextCandidates = recognizedCandidates.filter((candidate) => candidate.contextMatch)
  if (contextCandidates.length > 0) {
    return resolveRecognizedWindowsProcessCandidates(contextCandidates, candidates)
  }
  return resolveRecognizedWindowsProcessCandidates(recognizedCandidates, candidates)
}

function resolveWrapperForegroundProcessFromWindowsCandidates(
  candidates: readonly WindowsProcessCandidate[],
  allCandidates: readonly WindowsProcessCandidate[],
  contextPaths: readonly string[] | undefined
): WindowsForegroundIdentity {
  const contextCandidates = createRecognizedWindowsProcessCandidates(
    candidates,
    contextPaths
  ).filter((candidate) => candidate.contextMatch)
  return contextCandidates.length > 0
    ? resolveRecognizedWindowsProcessCandidates(contextCandidates, allCandidates)
    : { processName: null }
}

type RecognizedWindowsProcessCandidate = WindowsProcessRow & {
  contextMatch: boolean
  depth: number
  processName: string
  recognized: RecognizedAgentProcess
}

function createRecognizedWindowsProcessCandidates(
  candidates: readonly WindowsProcessCandidate[],
  contextPaths: readonly string[] | undefined
): RecognizedWindowsProcessCandidate[] {
  const normalizedContextPaths = normalizeContextPaths(contextPaths)
  return candidates.flatMap((candidate) => {
    const recognized = recognizeWindowsProcessCandidate(candidate)
    if (!recognized) {
      return []
    }
    return [
      {
        ...candidate,
        contextMatch: candidateMatchesContextPath(candidate, normalizedContextPaths),
        processName: recognized.processName,
        recognized
      }
    ]
  })
}

function resolveRecognizedWindowsProcessCandidates(
  recognizedCandidates: readonly RecognizedWindowsProcessCandidate[],
  allCandidates: readonly WindowsProcessCandidate[]
): WindowsForegroundIdentity {
  if (recognizedCandidates.length === 0) {
    return { processName: null }
  }
  const candidatesByPid = new Map(allCandidates.map((candidate) => [candidate.pid, candidate]))
  const leafCandidates = recognizedCandidates.filter(
    (candidate) =>
      !recognizedCandidates.some(
        (other) =>
          other.pid !== candidate.pid &&
          windowsCandidateIsAncestor(candidate, other, candidatesByPid)
      )
  )
  const leafIdentities = leafCandidates.map((candidate) =>
    resolveOuterWrapperForegroundIdentity(candidate.recognized, candidate, allCandidates)
  )
  const leafProcessNames = new Set(leafIdentities.map((identity) => identity.processName))
  // Windows lacks POSIX foreground markers; disagreeing recognized lineage leaves cannot prove one agent.
  if (leafProcessNames.size !== 1) {
    return { processName: null }
  }
  // Anchor the named outer wrapper; its embedded child may exit/restart while the wrapper stays live.
  const anchorProcessIds = new Set(leafIdentities.map((identity) => identity.processId))
  return {
    processName: [...leafProcessNames][0],
    // Distinct anchors agreeing on one name still leave no single liveness anchor.
    ...(anchorProcessIds.size === 1 ? { processId: [...anchorProcessIds][0] } : {})
  }
}

function windowsCandidateIsAncestor(
  candidate: WindowsProcessRow,
  other: WindowsProcessRow,
  candidatesByPid: ReadonlyMap<number, WindowsProcessRow>
): boolean {
  let current = candidatesByPid.get(other.ppid)
  while (current) {
    if (current.pid === candidate.pid) {
      return true
    }
    current = candidatesByPid.get(current.ppid)
  }
  return false
}

function recognizeWindowsProcessCandidate(
  candidate: WindowsProcessRow
): RecognizedAgentProcess | null {
  const fromCommand = recognizeAgentProcessFromCommandLine(candidate.command)
  if (fromCommand) {
    return fromCommand
  }
  // Honor explicit headless one-shot rejections (e.g. `claude.exe --print`) instead of falling back to basename.
  if (
    recognizeAgentProcessFromCommandLine(candidate.command, {
      includeHeadlessOneShot: true
    }) !== null
  ) {
    return null
  }
  return recognizeAgentProcessFromCommandLine(candidate.name)
}

function windowsCandidateMatchesFallbackWrapper(
  candidate: WindowsProcessRow,
  fallbackProcess: string
): boolean {
  const commandToken = candidate.command.trim().split(/\s+/, 1)[0] ?? ''
  return (
    isExpectedAgentProcess(candidate.name, fallbackProcess) ||
    isExpectedAgentProcess(commandToken, fallbackProcess)
  )
}
