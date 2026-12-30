import { useEffect } from 'react'

export const MOBILE_PAIRING_DEVICE_POLL_MS = 3000

function startDevicePolling(loadDevices: () => Promise<void>): () => void {
  let stopped = false
  let pending = false
  let timer: number | undefined

  const canPoll = (): boolean =>
    !stopped && document.visibilityState === 'visible' && document.hasFocus()

  function schedule(): void {
    if (canPoll()) {
      timer = window.setTimeout(poll, MOBILE_PAIRING_DEVICE_POLL_MS)
    }
  }

  function poll(): void {
    window.clearTimeout(timer)
    if (pending || !canPoll()) {
      return
    }
    pending = true
    // Wait for slow hosts before scheduling the next read.
    void loadDevices().finally(() => {
      pending = false
      schedule()
    })
  }

  schedule()
  window.addEventListener('focus', poll)
  document.addEventListener('visibilitychange', poll)
  return () => {
    stopped = true
    window.clearTimeout(timer)
    window.removeEventListener('focus', poll)
    document.removeEventListener('visibilitychange', poll)
  }
}

export function useMobilePairingDevicePolling({
  enabled,
  loadDevices
}: {
  enabled: boolean
  loadDevices: () => Promise<void>
}): void {
  useEffect(() => (enabled ? startDevicePolling(loadDevices) : undefined), [enabled, loadDevices])
}
