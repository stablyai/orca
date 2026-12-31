export type LaunchPromptReadiness =
  | { ready: true }
  | { ready: false; reason: 'default-surface-pending' | 'refused' }

/** Refused default Send keeps the draft before attachments or upload state can change. */
export function runLaunchPromptWhenReady<T>(
  launch: { readLaunchReadiness?: () => LaunchPromptReadiness },
  send: () => T,
  onRefused: (reason: 'default-surface-pending' | 'refused') => void
): T | false {
  const readiness = launch.readLaunchReadiness?.()
  if (readiness?.ready === false) {
    onRefused(readiness.reason)
    return false
  }
  return send()
}
