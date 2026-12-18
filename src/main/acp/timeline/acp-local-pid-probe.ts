// Kept apart from acp-background-task-timeline so location checks at startup skip the timeline.
export type AcpLocalPidProbeResult = 'alive' | 'exited' | 'unknown'
export type AcpLocalPidProbe = (pid: number) => AcpLocalPidProbeResult

/** Probe a process in this OS PID namespace: only ESRCH proves exit, and only a clean signal 0 proves a live same-user PID. */
export function probeLocalPid(pid: number): AcpLocalPidProbeResult {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return 'unknown'
  }
  try {
    process.kill(pid, 0)
    return 'alive'
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH'
      ? 'exited'
      : 'unknown'
  }
}
