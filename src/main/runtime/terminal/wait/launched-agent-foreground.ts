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
import { isTerminalForegroundObservation } from '../../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'

/** Set when the read's own fresh, fenced observation named exactly the agent asked about. */
export type ExactAgentName = { named: boolean }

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

/** Local POSIX uses a fresh terminal-scoped process group, avoiding slow global scans and stale icon names.
 * SSH accepts agent-positive group evidence then the relay's fresh name; group evidence never proves shell.
 * Windows cannot prove agent from shell/node.exe names or shared jobs, only shell-alone via confirmShellForeground. */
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
  if (!controller) {
    return 'unknown'
  }
  try {
    if (host.windows) {
      // Windows SSH relays lack even the shell-alone check.
      return (await controller.confirmShellForeground?.(ptyId)) ? 'shell' : 'unknown'
    }
    if (controller.supportsForegroundObservation?.(ptyId)) {
      const result = await controller.inspectProcess?.(ptyId, {
        foregroundOnly: true,
        ...(expectedIncarnationId ? { expectedIncarnationId } : {})
      })
      if (result && result.foregroundObservation !== undefined) {
        const observation = result.foregroundObservation
        if (
          !isTerminalForegroundObservation(observation) ||
          observation.ptyId !== ptyId ||
          (expectedIncarnationId && observation.ptyIncarnationId !== expectedIncarnationId) ||
          observation.verdict !== 'observed'
        ) {
          return 'unknown'
        }
        if (exact) {
          exact.named =
            agent !== null &&
            (requiresVerifiedForegroundAgent(agent)
              ? result.verifiedForegroundAgent === agent
              : recognizeAgentProcess(observation.processName)?.agent === agent)
        }
        if (agent !== null && requiresVerifiedForegroundAgent(agent)) {
          if (observation.foregroundKind === 'shell') {
            return 'shell'
          }
          return observation.processName &&
            isAgentForegroundProcess(observation.processName, agent, {
              verifiedForegroundAgent: result.verifiedForegroundAgent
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
    }
    if (!host.remote) {
      const rootPid = await readLocalPtyRootPid(controller, ptyId, expectedIncarnationId)
      const rows = rootPid ? await readTerminalProcessRows(rootPid) : null
      if (!rows || !rootPid) {
        return 'unknown'
      }
      const judged = judgeTerminalForeground(rows, rootPid, agent)
      if (judged === 'agent' && agent !== null && requiresVerifiedForegroundAgent(agent)) {
        return confirmAgentNameAtOwner(controller, ptyId, agent)
      }
      return judged
    }
    const askedAt = Date.now()
    const inspection = await controller.inspectProcess?.(ptyId)
    const evidence = inspection?.foregroundProcessEvidence
    const verifiedAgent =
      inspection && 'verifiedForegroundAgent' in inspection
        ? inspection.verifiedForegroundAgent
        : undefined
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
  return confirmAgentNameAtOwner(controller, ptyId, agent)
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

/** What a fresh process-table name at a local owner says is in front. Unlike the launched-agent
 *  read, it names `agent` on Windows and takes no other program for it. */
export async function readNamedAgentForeground(
  controller: Pick<RuntimePtyController, 'confirmForegroundProcess'> | null | undefined,
  ptyId: string,
  agent: TuiAgent
): Promise<LaunchedAgentForeground> {
  try {
    return judgeFreshForeground(
      (await controller?.confirmForegroundProcess?.(ptyId)) ?? null,
      agent
    )
  } catch {
    return 'unknown'
  }
}

async function confirmAgentNameAtOwner(
  controller:
    | Pick<RuntimePtyController, 'confirmForegroundProcess' | 'inspectProcess'>
    | null
    | undefined,
  ptyId: string,
  agent: TuiAgent
): Promise<LaunchedAgentForeground> {
  if (requiresVerifiedForegroundAgent(agent)) {
    const inspection = await controller?.inspectProcess?.(ptyId).catch(() => null)
    return inspection &&
      isAgentForegroundProcess(inspection.foregroundProcess, agent, {
        verifiedForegroundAgent: inspection.verifiedForegroundAgent
      })
      ? 'agent'
      : 'unknown'
  }
  const name = (await controller?.confirmForegroundProcess?.(ptyId)) ?? null
  return recognizeAgentProcess(name)?.agent === agent ? 'agent' : 'unknown'
}
