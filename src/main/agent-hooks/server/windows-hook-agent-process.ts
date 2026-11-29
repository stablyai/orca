import {
  readAgentProcessIdentity,
  type AgentProcessIdentity,
  type AgentProcessPresence
} from '../../../shared/agent-status/process/agent-process-presence'
import { isWindowsProcessStartTimeAvailable } from '../../windows/windows-process-table'

/** Drops a hook's Windows identity this host can't check: a recorded one moves exit and ownership
 *  decisions off the shell and job checks onto a probe that could only answer unverifiable. */
export function withoutUncheckableAgentProcess(body: unknown): unknown {
  if (
    process.platform !== 'win32' ||
    !body ||
    typeof body !== 'object' ||
    !('agentProcess' in body) ||
    isWindowsProcessStartTimeAvailable()
  ) {
    return body
  }
  return Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'agentProcess'))
}

/** A saved owner keeps its association but not a Windows process this host can no longer check. */
export function withoutUncheckablePresenceProcess(
  presence: AgentProcessPresence | undefined
): AgentProcessPresence | undefined {
  if (
    presence?.process?.platform !== 'win32' ||
    process.platform !== 'win32' ||
    isWindowsProcessStartTimeAvailable()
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
