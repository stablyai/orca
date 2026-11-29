import {
  readAgentProcessIdentity,
  type AgentProcessIdentity,
  type AgentProcessPresence
} from '../../../shared/agent-status/process/agent-process-presence'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../../windows/windows-process-table'

/** The flag and the single-PID read shipped in separate addon builds; reading our own proves both. */
const canCheckWindowsProcess = (): boolean =>
  isWindowsProcessStartTimeAvailable() && readWindowsProcessCreationTime(process.pid) !== null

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
