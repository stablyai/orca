import {
  readAgentProcessIdentity,
  type AgentProcessIdentity,
  type AgentProcessPresence
} from '../../../shared/agent-status/process/agent-process-presence'
import {
  readAgentProcess,
  type AgentProcessObservation
} from '../../../shared/agent-status/process/agent-process-presence-probe'
import { isForeignLinuxPidNamespace } from '../../../shared/agent-status/process/linux-pid-namespace'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../../windows/windows-process-table'

let windowsProcessCheckProven = false

/** The flag and the single-PID read shipped in separate addon builds; reading our own proves both.
 *  A success holds for the loaded addon, so only a failure is read again. */
function canCheckWindowsProcess(): boolean {
  windowsProcessCheckProven ||=
    isWindowsProcessStartTimeAvailable() && readWindowsProcessCreationTime(process.pid) !== null
  return windowsProcessCheckProven
}

/** The Windows hook posts its identity as `windowsAgentProcess`, which older builds ignore: their
 *  Windows probe can only answer unverifiable, so a recorded one would keep a dead owner from being
 *  retired by their shell checks. This build reads it as the hook's identity only where it can
 *  check one; elsewhere the shell and job checks keep deciding. */
export function readWindowsHookAgentProcess(body: unknown): unknown {
  if (!body || typeof body !== 'object' || !('windowsAgentProcess' in body)) {
    return body
  }
  const { windowsAgentProcess, ...rest } = body
  return process.platform === 'win32' && canCheckWindowsProcess() && !('agentProcess' in rest)
    ? { ...rest, agentProcess: windowsAgentProcess }
    : rest
}

/** A saved owner keeps its association but not a Windows process this host can no longer check. */
export function withoutUncheckablePresenceProcess(
  presence: AgentProcessPresence | undefined
): AgentProcessPresence | undefined {
  if (presence && isForeignLinuxPidNamespace(presence.process)) {
    const { process: _process, fallback: _fallback, suspended: _suspended, ...kept } = presence
    return kept
  }
  if (
    presence?.process?.platform !== 'win32' ||
    process.platform !== 'win32' ||
    canCheckWindowsProcess()
  ) {
    return presence
  }
  const { process: _process, fallback: _fallback, suspended: _suspended, ...kept } = presence
  return kept
}

/** Saves a Windows process where older builds don't read it: their Windows probe can only answer
 *  unverifiable, so a saved one would keep a dead owner from being retired by the shell checks. */
export function toSavedAgentPresence<T extends { process?: AgentProcessIdentity } | undefined>(
  presence: T
): T | (Omit<NonNullable<T>, 'process'> & { windowsProcess: AgentProcessIdentity }) {
  if (presence?.process?.platform !== 'win32') {
    return presence
  }
  const { process: windowsProcess, ...kept } = presence
  return { ...kept, windowsProcess }
}

/** The saved presence as this build reads it, with a Windows process back in `process`. */
export function fromSavedAgentPresence(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('windowsProcess' in value)) {
    return value
  }
  const { windowsProcess, ...kept } = value
  const process = readAgentProcessIdentity(windowsProcess)
  return process?.platform === 'win32' ? { ...kept, process } : kept
}

/** This host's process read for an agent identity; Windows needs the main-process addon. */
export async function readHostAgentProcess(pid: number): Promise<AgentProcessObservation> {
  return process.platform === 'win32' ? readWindowsAgentProcess(pid) : readAgentProcess(pid)
}

/** The hook exe's startTime: creation time in Unix ms, which the process-tree addon reads alike. */
function readWindowsAgentProcess(pid: number): AgentProcessObservation {
  // Signal 0 checks the exit code, so an exited agent whose handle is still held reads as gone.
  try {
    process.kill(pid, 0)
  } catch (error) {
    // Access denied can't tell a live agent from an exited one whose handle is still held.
    const exited = error instanceof Error && 'code' in error && error.code === 'ESRCH'
    return { verdict: exited ? 'exited' : 'unverifiable' }
  }
  // Read after the liveness check: a PID reused in between carries a later creation time.
  const created = isWindowsProcessStartTimeAvailable() ? readWindowsProcessCreationTime(pid) : null
  return created === null
    ? { verdict: 'unverifiable' }
    : { verdict: 'live', startTime: String(created), zombie: false }
}
