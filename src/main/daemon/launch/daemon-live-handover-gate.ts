export function liveHandoverDeclineReason(
  kind: 'same-protocol' | 'cross-protocol',
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform === 'linux') {
    return 'Linux terminal scopes are still bound to the running daemon; keeping it so open terminals stay alive'
  }
  if (platform === 'win32') {
    return 'Windows terminal jobs are still bound to the running daemon; keeping it so open terminals stay alive'
  }
  return kind === 'same-protocol'
    ? 'same-protocol live handover is temporarily disabled while per-platform takeover is rolled out'
    : null
}

export function describeHandoverDeclineReason(reason: string | undefined): string {
  if (reason === 'detached_rust_host_inactive' || reason === 'non_rust_sessions_present') {
    return 'this install has no terminal host that can move running sessions'
  }
  return reason || 'incumbent declined handover'
}

export function logKeepingRunningDaemon(reason: string): void {
  console.warn(
    `[daemon] Keeping the running terminal daemon: cannot take over in place (${reason})`
  )
}
