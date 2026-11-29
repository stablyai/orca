import type { AgentProcessPresence } from '../../../shared/agent-status/process/agent-process-presence'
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
