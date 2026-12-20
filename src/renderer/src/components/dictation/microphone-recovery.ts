import { buildAudioCaptureConstraints } from './microphone-devices'

const RECOVERY_WINDOW_MS = 1800
const DEFAULT_FALLBACK_MS = 750
const RETRY_MS = 200

export function createMicrophoneFallbackNotice(notify: () => void) {
  let notifiedFor: string | null = null
  return (preferredDeviceId: string | null, fellBack: boolean): void => {
    if (!fellBack) {
      notifiedFor = null
    } else if (notifiedFor !== preferredDeviceId) {
      notifiedFor = preferredDeviceId
      notify()
    }
  }
}

export function watchMicrophoneTrack(
  initialTrack: MediaStreamTrack,
  preferredDeviceId: string | null,
  replaceStream: (stream: MediaStream, fellBack: boolean) => void,
  onCaptureLost: () => void,
  onInterrupted?: () => void
): () => void {
  const devices = navigator.mediaDevices
  let track = initialTrack
  let cancelRecovery: (() => void) | undefined

  function cleanup(): void {
    track.removeEventListener('ended', recover)
    devices.removeEventListener('devicechange', checkTrack)
    cancelRecovery?.()
  }

  function checkTrack(): void {
    if (track.readyState !== 'live') {
      recover()
    }
  }

  function recover(): void {
    if (cancelRecovery) {
      return
    }
    track.removeEventListener('ended', recover)
    onInterrupted?.()
    let retry: ReturnType<typeof setTimeout> | undefined
    const deadline = setTimeout(() => {
      cleanup()
      onCaptureLost()
    }, RECOVERY_WINDOW_MS)
    let cancelled = false
    cancelRecovery = () => {
      cancelled = true
      clearTimeout(deadline)
      clearTimeout(retry)
    }

    let defaultStarted = false
    function tryDefault(): void {
      defaultStarted = true
      void attempt(null)
    }

    async function attempt(deviceId: string | null): Promise<void> {
      let stream: MediaStream | undefined
      try {
        stream = await devices.getUserMedia(buildAudioCaptureConstraints(deviceId))
        const next = stream.getAudioTracks()[0]
        if (!cancelled && next?.readyState === 'live') {
          replaceStream(stream, preferredDeviceId !== null && deviceId === null)
          cancelRecovery?.()
          cancelRecovery = undefined
          track = next
          track.addEventListener('ended', recover)
          return
        }
      } catch {
        // The new route may still be opening.
      }
      stream?.getTracks().forEach((item) => item.stop())
      if (cancelled) {
        return
      }
      if (!deviceId) {
        retry = setTimeout(tryDefault, RETRY_MS)
      } else if (!defaultStarted) {
        clearTimeout(retry)
        tryDefault()
      }
    }

    // A pending getUserMedia cannot be aborted. Reserve time for the default input.
    if (preferredDeviceId) {
      retry = setTimeout(tryDefault, DEFAULT_FALLBACK_MS)
    }
    void attempt(preferredDeviceId)
  }

  track.addEventListener('ended', recover)
  devices.addEventListener('devicechange', checkTrack)
  checkTrack()
  return cleanup
}
