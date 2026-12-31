// Re-armed after each host reply: a slow relay dial must not eat the window the desktop needs to install the credential.
export function createPairingStageDeadline(timeoutMs: number, onExpire: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const clear = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    arm(): void {
      if (stopped) {
        return
      }
      clear()
      timer = setTimeout(onExpire, timeoutMs)
    },
    stop(): void {
      stopped = true
      clear()
    }
  }
}
