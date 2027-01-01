import type { IPty } from 'node-pty'
import type { PtyChildProcessVerdict } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import { getCheapProcessTableSnapshot } from '#shared/process-observation/tables/cheap-process-table-snapshot-reader'
import {
  getProcessTableSnapshot,
  getStrictProcessTableSnapshotWithAge
} from '#shared/process-observation/tables/process-table-snapshot-reader'
import {
  confirmShellForegroundProcess,
  type AgentForegroundProcessResolution
} from '../foreground/agent-process'
import { confirmFreshPtyForeground } from '../foreground/pty-confirmation'
import {
  createPtyForegroundResolver,
  ptyProcessNameIsSpawnFile
} from '../../daemon/pty-subprocess/spawn-file-foreground-process'
import {
  inspectSpawnFileChildProcessesFromRows,
  inspectSpawnFileWindowsChildProcesses,
  resolveLiveShellNameFromRows
} from '../../daemon/pty-subprocess/spawn-file-child-processes'
import { buildPaneProcessFingerprint } from '../foreground/posix-pane-fingerprint'
import { isRetiredPtyMaster } from '../../pty/process-retirement/node-pty-master-fd-retirement'
import { ptyShellProcessId } from '../../windows/windows-pty-job'
import { resolveForegroundFallbackProcess } from './local-pty-launch-context'
import {
  ptyAgentForegroundContextPaths,
  ptyLastRecognizedForeground,
  ptyProcesses,
  ptyReportsChildExitStatus,
  getPtyShellName,
  ptyShellPath,
  ptyWslDistroById
} from './local-pty-provider-state'
import { resolveStableForegroundProcess } from '../foreground/stable-process'
import {
  canRevalidateCachedAgentWithoutScan,
  judgeCachedAgentJobEvidence
} from '../foreground/windows/cached-agent-revalidation'
import {
  isWindowsPtyJobReadable,
  readWindowsPtyJobProcessIdsAsync
} from '../foreground/windows/pty-job-membership'

/** Retired masters still report the spawn name; inspect the descriptor first so unreadability cannot prove idle. */
export async function inspectLocalPtyChildProcesses(
  id: string,
  fresh = true,
  ignoreDetached = false,
  jobMembershipOnly = false,
  scanChildProcesses = false,
  ignoreIdleNestedShells = false
): Promise<PtyChildProcessVerdict> {
  const proc = ptyProcesses.get(id)
  if (!proc) {
    return 'no-children'
  }
  if (isRetiredPtyMaster(proc)) {
    return 'unverifiable'
  }
  try {
    if (process.platform === 'win32') {
      if (
        ignoreIdleNestedShells &&
        (Boolean(ptyWslDistroById.get(id)?.trim()) ||
          isWslShellName(ptyShellPath.get(id)) ||
          isWslShellName(proc.process))
      ) {
        return 'unverifiable'
      }
      const verdict = await inspectSpawnFileWindowsChildProcesses(
        proc,
        ptyShellPath.get(id) ?? '',
        {
          fresh,
          ignoreDetached,
          jobMembershipOnly,
          ignoreIdleNestedShells
        }
      )
      return ptyProcesses.get(id) === proc ? verdict : 'unverifiable'
    }
    if (ptyProcessNameIsSpawnFile(proc) || scanChildProcesses) {
      const snapshot = await getStrictProcessTableSnapshotWithAge()
      return ptyProcesses.get(id) === proc
        ? inspectSpawnFileChildProcessesFromRows(
            snapshot.rows,
            proc.pid,
            resolveLiveShellNameFromRows(
              snapshot.rows,
              proc.pid,
              getPtyShellName(id) ?? null,
              ptyReportsChildExitStatus.get(id) === false
            ),
            undefined,
            ignoreIdleNestedShells ? { ignoreIdleNestedShells: true } : undefined
          )
        : 'unverifiable'
    }
    const foreground = proc.process
    const shell = getPtyShellName(id)
    if (!shell) {
      return 'children'
    }
    return foreground === shell ? 'no-children' : 'children'
  } catch {
    // An unreadable PTY is not evidence that its children exited.
    return 'unverifiable'
  }
}

export async function hasLocalPtyChildProcesses(id: string): Promise<boolean> {
  return (await inspectLocalPtyChildProcesses(id)) !== 'no-children'
}

/** Reprove an anchored POSIX agent from an unchanged cheap-tier fingerprint; unanchored panes still need discovery. */
async function revalidateCachedPosixAgent(
  proc: { pid: number },
  cachedEntry: {
    name: string
    steady?: { fingerprint: string; fallbackProcess: string | null } | null
  },
  fallbackProcess: string | null
): Promise<boolean> {
  const steady = cachedEntry.steady
  if (!steady || steady.fallbackProcess !== fallbackProcess) {
    return false
  }
  try {
    const observed = await buildPaneProcessFingerprint(
      await getCheapProcessTableSnapshot(),
      proc.pid
    )
    return observed !== null && observed === steady.fingerprint
  } catch {
    return false
  }
}

type RecognizedForeground = NonNullable<ReturnType<typeof ptyLastRecognizedForeground.get>>

type JobEvidence =
  /** The cached agent still runs; no scan is needed. */
  | 'stands'
  /** Its process is alive but was last recognized too long ago. */
  | 'alive'
  | 'unavailable'
  /** The job proves nothing for the cached agent, so the scan decides alone. */
  | 'none'
  | 'pty-replaced'

/** Job membership revalidates cached Windows agents without a fragile whole-table scan or console helper (#10857). */
async function checkCachedAgentInWindowsJob(
  id: string,
  proc: IPty,
  cachedEntry: RecognizedForeground | undefined
): Promise<JobEvidence> {
  try {
    const paneProcessIds = await readWindowsPtyJobProcessIdsAsync(proc)
    if (ptyProcesses.get(id) !== proc) {
      return 'pty-replaced'
    }
    const verdict = judgeCachedAgentJobEvidence({
      jobProcessIds: paneProcessIds,
      jobSupported: isWindowsPtyJobReadable(),
      shellPid: ptyShellProcessId(proc) ?? proc.pid,
      anchorProcessId: cachedEntry?.pid ?? null,
      identityAgeMs: Date.now() - (cachedEntry?.at ?? 0)
    })
    if (verdict === 'confirmed' || verdict === 'unproven') {
      return 'stands'
    }
    if (verdict === 'exited') {
      // Complete, inescapable job membership proves only the shell remains; retire identity before scanning.
      ptyLastRecognizedForeground.delete(id)
    } else if (verdict === 'anchor-exited' && cachedEntry) {
      // Other members may include a restarted successor; retain age-bounded unanchored identity across a degraded scan.
      ptyLastRecognizedForeground.set(id, { ...cachedEntry, pid: null })
    }
    return verdict === 'recheck' ? 'alive' : verdict === 'unavailable' ? 'unavailable' : 'none'
  } catch {
    return 'unavailable'
  }
}

/** Updates the remembered agent from a scan. False when the PTY was replaced meanwhile. */
async function rememberScannedForeground(
  id: string,
  proc: IPty,
  fallbackProcess: string | null,
  scan: {
    resolution: AgentForegroundProcessResolution
    /** Null when the scan settles that no agent runs. */
    agent: string | null
    conclusive: boolean
    /** The Windows job proved the remembered agent alive and the scan didn't contradict it. */
    aliveInJob: boolean
  }
): Promise<boolean> {
  const { resolution, agent, conclusive, aliveInJob } = scan
  if (!agent) {
    ptyLastRecognizedForeground.delete(id)
  } else if (conclusive) {
    const steady = await readPosixSteadyState(proc.pid, fallbackProcess)
    if (ptyProcesses.get(id) !== proc) {
      return false
    }
    // Only a positive recognition restarts the age bound.
    ptyLastRecognizedForeground.set(id, {
      name: agent,
      pid: agent === resolution.processName ? (resolution.processId ?? null) : null,
      at: Date.now(),
      steady
    })
  } else if (aliveInJob) {
    // Refresh confirmed anchor liveness so the cheap path resumes after this scan.
    const entry = ptyLastRecognizedForeground.get(id)
    if (entry) {
      ptyLastRecognizedForeground.set(id, { ...entry, at: Date.now() })
    }
  }
  return true
}

export async function getLocalPtyForegroundProcess(id: string): Promise<string | null> {
  const proc = ptyProcesses.get(id)
  if (!proc) {
    ptyLastRecognizedForeground.delete(id)
    return null
  }
  const fallbackProcess = resolveForegroundFallbackProcess(
    ptyProcessNameIsSpawnFile(proc) ? (getPtyShellName(id) ?? null) : proc.process || null,
    getPtyShellName(id)
  )
  const cachedEntry = ptyLastRecognizedForeground.get(id)
  const cachedAgent = cachedEntry?.name ?? null
  let jobEvidence: JobEvidence = 'none'
  if (
    process.platform === 'win32' &&
    canRevalidateCachedAgentWithoutScan(cachedAgent, fallbackProcess)
  ) {
    jobEvidence = await checkCachedAgentInWindowsJob(id, proc, cachedEntry)
    if (jobEvidence === 'pty-replaced') {
      return null
    }
    if (jobEvidence === 'stands') {
      return cachedAgent
    }
  }
  if (
    process.platform !== 'win32' &&
    cachedEntry &&
    cachedAgent !== null &&
    (await revalidateCachedPosixAgent(proc, cachedEntry, fallbackProcess))
  ) {
    if (ptyProcesses.get(id) !== proc) {
      return null
    }
    ptyLastRecognizedForeground.set(id, { ...cachedEntry, at: Date.now() })
    return cachedAgent
  }
  try {
    const resolution = await createPtyForegroundResolver(proc)(proc.pid, fallbackProcess, {
      contextPaths: ptyAgentForegroundContextPaths.get(id),
      ...(cachedEntry?.pid != null
        ? { anchorProcessId: cachedEntry.pid, anchorProcessName: cachedEntry.name }
        : {})
    })
    // Why: the scan can outlive PTY teardown/id reuse; stale results must not resurrect cache for a foreign id.
    if (ptyProcesses.get(id) !== proc) {
      return null
    }
    // Why: a degraded scan reporting shell-as-foreground fires a false "agent done"; keep last recognized agent instead.
    const lastRecognizedAgent = ptyLastRecognizedForeground.get(id)?.name ?? null
    const resolvedAgent = resolution.processName
      ? recognizeAgentProcessFromCommandLine(resolution.processName)
      : null
    // A scan proving anchor PID reuse overrides otherwise valid job membership.
    const anchorContradicted = resolution.anchorPidForeign === true
    // An unavailable job read cannot prove exit; a live job anchor outranks a snapshot missing its row.
    const jobOutranksScan = jobEvidence !== 'none' && !anchorContradicted && resolvedAgent === null
    const stableResolution = jobOutranksScan ? { ...resolution, available: false } : resolution
    const stable = resolveStableForegroundProcess(stableResolution, lastRecognizedAgent)
    const isCurrent = await rememberScannedForeground(id, proc, fallbackProcess, {
      resolution,
      agent: stable.lastRecognizedAgent,
      conclusive: stableResolution.available,
      aliveInJob: jobEvidence === 'alive' && !anchorContradicted
    })
    return isCurrent ? stable.processName : null
  } catch {
    if (ptyProcesses.get(id) !== proc) {
      return null
    }
    // Why: an inspection error is a degraded read; fall back to last recognized agent (null reads as an exit).
    return ptyLastRecognizedForeground.get(id)?.name ?? null
  }
}

/** Null for Windows/unfenced panes, requiring a full scan next time. */
async function readPosixSteadyState(
  shellPid: number,
  fallbackProcess: string | null
): Promise<{ fingerprint: string; fallbackProcess: string | null } | null> {
  if (process.platform === 'win32') {
    return null
  }
  try {
    const fingerprint = await buildPaneProcessFingerprint(await getProcessTableSnapshot(), shellPid)
    return fingerprint === null ? null : { fingerprint, fallbackProcess }
  } catch {
    return null
  }
}

export async function confirmLocalPtyForegroundProcess(
  id: string,
  decision = false
): Promise<string | null> {
  const proc = ptyProcesses.get(id)
  if (!proc) {
    return null
  }
  try {
    const windowsDecision = decision && process.platform === 'win32'
    const cached = ptyLastRecognizedForeground.get(id)
    const anchor = cached ? { processName: cached.name, pid: cached.pid } : null
    const { resolution, processName } = await confirmFreshPtyForeground({
      process: proc,
      fallbackProcess: resolveForegroundFallbackProcess(
        ptyProcessNameIsSpawnFile(proc) ? (getPtyShellName(id) ?? null) : proc.process || null,
        getPtyShellName(id)
      ),
      contextPaths: ptyAgentForegroundContextPaths.get(id),
      decision: windowsDecision,
      anchor,
      anchorAt: cached?.at
    })
    // Why: a fresh scan can outlive this PTY id; never publish identity from an exited or same-id-reusing session.
    if (ptyProcesses.get(id) !== proc) {
      return null
    }
    if (windowsDecision) {
      const recognized = recognizeAgentProcessFromCommandLine(resolution.processName ?? '')
      if (resolution.available && recognized) {
        ptyLastRecognizedForeground.set(id, {
          name: recognized.processName,
          pid: resolution.processId ?? null,
          at: Date.now(),
          steady: null
        })
      } else if (processName !== anchor?.processName) {
        ptyLastRecognizedForeground.delete(id)
      }
      return processName
    }
    return resolution.available ? resolution.processName : null
  } catch {
    return null
  }
}

export async function confirmLocalPtyShellForeground(id: string): Promise<boolean> {
  const proc = ptyProcesses.get(id)
  if (!proc) {
    return false
  }
  const confirmed = await confirmShellForegroundProcess(
    ptyShellProcessId(proc),
    ptyShellPath.get(id),
    process.platform === 'win32'
      ? { readWindowsPtyJobProcessIds: () => readWindowsPtyJobProcessIdsAsync(proc) }
      : {}
  )
  return ptyProcesses.get(id) === proc && confirmed
}
