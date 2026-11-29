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
