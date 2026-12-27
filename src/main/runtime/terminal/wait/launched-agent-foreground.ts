import {
  isAgentForegroundProcess,
  isExpectedAgentProcess,
  isNodeInterpreterOfAgent,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '../../../../shared/agent-status/process/agent-process-recognition'
import { PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS } from '../../../../shared/process-observation/tables/process-table-snapshot'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import { judgeTerminalForeground } from '../lifecycle/terminal-foreground-group'
import { readTerminalProcessRows } from '../../../pty/process-retirement/terminal-process-rows'
import {
  isTerminalForegroundObservation,
  verifiedProcessKeyFor
} from '#shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import {
  confirmAgentNameAtOwner,
  inspectionVerifiesAgent,
  readConsistentForegroundEvidence,
  readWindowsLaunchedAgentForeground,
  setExactAgentProof,
  type ExactAgentProof
} from './launched-agent-foreground-owner'

/** Set when the read's own fresh, fenced observation named exactly the agent asked about. */
export type ExactAgentName = ExactAgentProof & {
  foregroundPgid?: number
}

export type LaunchedAgentHost = {
  remote: boolean
  windows: boolean
  /** Only a local non-WSL Windows pane can prove its shell alone in its job; wsl.exe and SSH reads stay unknown. */
  shellAloneProvable: boolean
}

export function describeLaunchedAgentHost(
  pty: { connectionId: string | null; isWsl: boolean | null } | undefined,
  remotePathFlavor: () => 'posix' | 'win32'
): LaunchedAgentHost {
  const remote = !!pty?.connectionId
  // A local WSL pane still runs on a Windows host, whose process reads cannot see into it.
  const windows = remote ? remotePathFlavor() === 'win32' : process.platform === 'win32'
  return { remote, windows, shellAloneProvable: windows && !remote && pty?.isWsl === false }
}

/** Unverifiable reasons that still saw an agent row in the pane's foreground group. Anything else (an unreadable
 * table, a missing anchor, another terminal such as `sudo -i`'s pty, withheld argv, a reason this build does not know)
 * proves nothing, so a cached name cannot fill the gap. */
const NAME_COMPLETES_EVIDENCE: ReadonlySet<string> = new Set([
  'ambiguous_foreground_group',
  'multiplexer_boundary',
  'candidate_start_time_missing'
])

// A relay's cached snapshot is up to one TTL old plus its capture time, which a busy host keeps under another TTL.
const EVIDENCE_MAX_AGE_MS = 2 * PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS

function judgeFreshForeground(
  processName: string | null,
  agent: TuiAgent | null
): LaunchedAgentForeground {
  if (processName && isLaunchedAgent(processName, agent)) {
    return 'agent'
  }
  return processName && isLaunchShell(processName) ? 'shell' : 'unknown'
}

function isLaunchShell(processName: string): boolean {
  return isShellProcess(processName.replace(/^-/, ''))
}

function isLaunchedAgent(
  processName: string,
  agent: TuiAgent | null,
  verifiedForegroundAgent?: TuiAgent | null
): boolean {
  if (agent !== null && requiresVerifiedForegroundAgent(agent)) {
    return isAgentForegroundProcess(processName, agent, { verifiedForegroundAgent })
  }
  return (
    agent !== null &&
    (recognizeAgentProcess(processName)?.agent === agent ||
      isExpectedAgentProcess(processName, TUI_AGENT_CONFIG[agent].expectedProcess))
  )
}

/** The root process of one local pane, from a read of that pane alone; undefined once it was replaced. */
export async function readLocalPtyRootPid(
  controller: Pick<RuntimePtyController, 'listProcesses'> | null,
  ptyId: string,
  expectedIncarnationId?: string
): Promise<number | undefined> {
  const panes = await controller?.listProcesses?.(LOCAL_EXECUTION_HOST_ID, {
    ptyIds: [ptyId],
    targetOwnerOnly: true
  })
  const target = panes?.find((pane) => pane.id === ptyId)
  return expectedIncarnationId &&
    target?.incarnationId &&
    target.incarnationId !== expectedIncarnationId
    ? undefined
    : target?.rootProcessId
}

type ObservedForegroundArgs = {
  observation: unknown
  evidence: ReturnType<typeof readConsistentForegroundEvidence>
  ptyId: string
  host: { remote: boolean }
  agent: TuiAgent | null
  expectedIncarnationId?: string
  exact?: ExactAgentName
}

function judgeObservedForeground(args: ObservedForegroundArgs): LaunchedAgentForeground {
  const { observation, evidence, ptyId, host, agent, expectedIncarnationId, exact } = args
  if (
    !isTerminalForegroundObservation(observation) ||
    observation.ptyId !== ptyId ||
    (expectedIncarnationId && observation.ptyIncarnationId !== expectedIncarnationId) ||
    observation.verdict !== 'observed'
  ) {
    return 'unknown'
  }
  if (exact) {
    const named =
      agent !== null &&
      (requiresVerifiedForegroundAgent(agent)
        ? observation.foregroundKind !== 'shell' &&
          isAgentForegroundProcess(observation.processName, agent, {
            verifiedForegroundAgent: evidence.verifiedForegroundAgent
          })
        : recognizeAgentProcess(observation.processName)?.agent === agent)
    exact.foregroundPgid = observation.foregroundPgid
    setExactAgentProof(
      exact,
      named,
      named && agent !== null && requiresVerifiedForegroundAgent(agent)
        ? verifiedProcessKeyFor(evidence, agent)
        : undefined
    )
  }
  if (agent !== null && requiresVerifiedForegroundAgent(agent)) {
    if (observation.foregroundKind === 'shell') {
      return 'shell'
    }
    return observation.processName &&
      isAgentForegroundProcess(observation.processName, agent, {
        verifiedForegroundAgent: evidence.verifiedForegroundAgent
      })
      ? 'agent'
      : 'unknown'
  }
  // Local policy has always admitted any non-shell, including user wrappers.
  if (!host.remote) {
    return observation.foregroundKind === 'shell' ? 'shell' : 'agent'
  }
  return judgeFreshForeground(observation.processName, agent)
}

/** Local POSIX uses a fresh terminal-scoped process group, avoiding slow global scans and stale icon names.
 * SSH accepts agent-positive group evidence then the relay's fresh name; group evidence never proves shell.
 * Windows proves only host-verified agent identity or shell-alone via confirmShellForeground. */
export async function readLaunchedAgentForeground(
  controller: Pick<
    RuntimePtyController,
    | 'supportsForegroundObservation'
    | 'getForegroundProcess'
    | 'confirmForegroundProcess'
    | 'confirmShellForeground'
    | 'inspectProcess'
    | 'listProcesses'
  > | null,
  host: { remote: boolean; windows: boolean },
  ptyId: string,
  agent: TuiAgent | null,
  expectedIncarnationId?: string,
  exact?: ExactAgentName
): Promise<LaunchedAgentForeground> {
  setExactAgentProof(exact, false)
  if (!controller) {
    return 'unknown'
  }
  try {
    if (host.windows) {
      return await readWindowsLaunchedAgentForeground(
        controller,
        ptyId,
        agent,
        expectedIncarnationId,
        exact
      )
    }
    if (controller.supportsForegroundObservation?.(ptyId)) {
      const result = await controller.inspectProcess?.(ptyId, {
        foregroundOnly: true,
        ...(expectedIncarnationId ? { expectedIncarnationId } : {})
      })
      if (result && result.foregroundObservation !== undefined) {
        return judgeObservedForeground({
          observation: result.foregroundObservation,
          evidence: readConsistentForegroundEvidence(result),
          ptyId,
          host,
          agent,
          expectedIncarnationId,
          exact
        })
      }
    }
    if (!host.remote) {
      const rootPid = await readLocalPtyRootPid(controller, ptyId, expectedIncarnationId)
      const rows = rootPid ? await readTerminalProcessRows(rootPid) : null
      if (!rows || !rootPid) {
        return 'unknown'
      }
      const judged = judgeTerminalForeground(rows, rootPid, agent)
      if (judged === 'agent' && agent !== null && requiresVerifiedForegroundAgent(agent)) {
        return await confirmAgentNameAtOwner(controller, ptyId, agent, exact)
      }
      return judged
    }
    const askedAt = Date.now()
    const inspection = await controller.inspectProcess?.(ptyId)
    const evidence = inspection?.foregroundProcessEvidence
    const resolved = readConsistentForegroundEvidence(inspection)
    const verifiedAgent = resolved.verifiedForegroundAgent
    const verifiedProcessKey = agent !== null ? verifiedProcessKeyFor(resolved, agent) : undefined
    if (
      evidence?.verdict === 'live' &&
      evidence.fence.platform === 'posix' &&
      evidence.processName &&
      isLaunchedAgent(evidence.processName, agent, verifiedAgent === agent ? agent : null)
    ) {
      // Begun no more than one TTL before the read was asked (so any age within one TTL), however long ps took.
      if (
        Date.now() - evidence.capturedAgeMs >=
        askedAt - PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS
      ) {
        if (exact && agent !== null && requiresVerifiedForegroundAgent(agent)) {
          setExactAgentProof(exact, true, verifiedProcessKey)
        }
        return 'agent'
      }
      // Up to two TTLs the agent may have exited since: a foreground read now decides.
      if (evidence.capturedAgeMs <= EVIDENCE_MAX_AGE_MS && controller.confirmForegroundProcess) {
        return judgeFreshForeground(await controller.confirmForegroundProcess(ptyId), agent)
      }
    }
    // Only evidence that saw an agent row it could not fence alone lets a name complete it.
    const completable =
      evidence?.verdict === 'unverifiable' &&
      evidence.capturedAgeMs <= EVIDENCE_MAX_AGE_MS &&
      NAME_COMPLETES_EVIDENCE.has(evidence.reason)
    // The tracker's name can be its 1s display cache; for completion read it now where the host can.
    const foreground =
      completable && controller.confirmForegroundProcess
        ? await controller.confirmForegroundProcess(ptyId)
        : await controller.getForegroundProcess(ptyId)
    if (!foreground) {
      return 'unknown'
    }
    if (
      isLaunchShell(foreground) &&
      (!agent || !isExpectedAgentProcess(foreground, TUI_AGENT_CONFIG[agent].expectedProcess))
    ) {
      return 'shell'
    }
    // Legacy: relays that send no evidence (older versions) keep the possibly cached name.
    if (!evidence) {
      return requiresVerifiedForegroundAgent(agent) ? 'unknown' : 'agent'
    }
    if (!completable) {
      return 'unknown'
    }
    // Relays before same-agent dedupe call npm Codex's two rows ambiguous and name its `node` wrapper.
    return isLaunchedAgent(foreground, agent) ||
      (evidence.reason === 'ambiguous_foreground_group' &&
        agent !== null &&
        !requiresVerifiedForegroundAgent(agent) &&
        isNodeInterpreterOfAgent(foreground, agent))
      ? 'agent'
      : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** `agent` only when the program in front is `agent` itself: the launched-agent read, which on a
 *  local host admits any non-shell, then a fresh process-table name at the owner that names it. */
export async function readExactAgentForeground(
  runtime: {
    readLaunchedAgentForeground(
      ptyId: string,
      agent: TuiAgent,
      exact?: ExactAgentName
    ): Promise<LaunchedAgentForeground>
  },
  controller:
    | Pick<RuntimePtyController, 'confirmForegroundProcess' | 'inspectProcess'>
    | null
    | undefined,
  ptyId: string,
  agent: TuiAgent
): Promise<LaunchedAgentForeground> {
  const exact: ExactAgentName = { named: false }
  const foreground = await runtime.readLaunchedAgentForeground(ptyId, agent, exact)
  if (foreground !== 'agent' || exact.named) {
    return foreground
  }
  return confirmAgentNameAtOwner(controller, ptyId, agent, exact)
}

/** The same exact read for a local owner without foreground observation, scoped to the terminal of
 *  the root PID its reattach discovery listed rather than refetching the owner's every session. */
export async function readAdoptedRootAgentForeground(
  controller:
    | Pick<RuntimePtyController, 'confirmForegroundProcess' | 'inspectProcess'>
    | null
    | undefined,
  rootPid: number,
  ptyId: string,
  agent: TuiAgent
): Promise<LaunchedAgentForeground> {
  try {
    const rows = await readTerminalProcessRows(rootPid)
    const foreground = rows ? judgeTerminalForeground(rows, rootPid, agent) : 'unknown'
    return foreground === 'agent'
      ? await confirmAgentNameAtOwner(controller, ptyId, agent)
      : foreground
  } catch {
    return 'unknown'
  }
}

/** What a fresh process-table name at a local owner says is in front, plus a verified-only agent
 *  from owner inspection. Unlike the launched-agent read, it names non-verified agents on Windows. */
export async function readNamedAgentForeground(
  controller:
    | Pick<RuntimePtyController, 'confirmForegroundProcess' | 'inspectProcess'>
    | null
    | undefined,
  ptyId: string,
  agent: TuiAgent
): Promise<LaunchedAgentForeground> {
  try {
    if (requiresVerifiedForegroundAgent(agent)) {
      const inspection = await controller?.inspectProcess?.(ptyId)
      if (inspectionVerifiesAgent(inspection, agent)) {
        return 'agent'
      }
      const name = (await controller?.confirmForegroundProcess?.(ptyId)) ?? null
      return name && isLaunchShell(name) ? 'shell' : 'unknown'
    }
    return judgeFreshForeground(
      (await controller?.confirmForegroundProcess?.(ptyId)) ?? null,
      agent
    )
  } catch {
    return 'unknown'
  }
}
