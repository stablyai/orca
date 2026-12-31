/** Refused default Send keeps the draft before attachments or upload state can change. */
export function runLaunchPromptWhenReady<T>(
  launch: { isLaunchReady?: () => boolean },
  send: () => T,
  onPending: () => void
): T | false {
  if (launch.isLaunchReady?.() === false) {
    onPending()
    return false
  }
  return send()
}
