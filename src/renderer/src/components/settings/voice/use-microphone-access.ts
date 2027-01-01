import { useCallback, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  isMicrophonePermissionDenied,
  microphoneAccessErrorMessage
} from './microphone-access-error'

type MicrophoneAccessResult = { error: string | null; grantedBySystem: boolean }

const failed = (error: string): MicrophoneAccessResult => ({ error, grantedBySystem: false })

/** Opens the microphone; a refusal asks the system for permission and then opens it again. */
async function openMicrophoneWithPermission(
  openStream: () => Promise<void>,
  isMounted: () => boolean
): Promise<MicrophoneAccessResult> {
  try {
    await openStream()
    return { error: null, grantedBySystem: false }
  } catch (error) {
    if (!isMicrophonePermissionDenied(error)) {
      return failed(microphoneAccessErrorMessage(error))
    }
  }

  let result: Awaited<ReturnType<typeof window.api.developerPermissions.request>>
  try {
    result = await window.api.developerPermissions.request({ id: 'microphone' })
  } catch (error) {
    // Strip this IPC error’s wrapper; microphone reopen never happened, so do not report an open failure.
    return failed(
      extractIpcErrorMessage(
        error,
        translate(
          'auto.components.settings.VoicePane.ad5d036ecc',
          'Could not request microphone permission. Voice dictation was not enabled.'
        )
      )
    )
  }
  if (!isMounted()) {
    return { error: null, grantedBySystem: false }
  }
  if (result.status !== 'granted') {
    return failed(
      result.openedSystemSettings
        ? translate(
            'auto.components.settings.VoiceMicrophoneSetting.openedSystemSettings',
            'Opened macOS Privacy & Security. Grant microphone access, then try again.'
          )
        : translate(
            'auto.components.settings.VoiceMicrophoneSetting.permissionDenied',
            'Microphone access is blocked. Grant it in your system settings, then try again.'
          )
    )
  }
  try {
    await openStream()
    return { error: null, grantedBySystem: true }
  } catch (error) {
    return failed(microphoneAccessErrorMessage(error))
  }
}

/** The "Allow access" request of the microphone setting; success rescans the devices. */
export function useMicrophoneAccess(refreshDevices: () => Promise<void>): {
  accessPending: boolean
  accessError: string | null
  statusRegion: React.JSX.Element
  requestAccess: () => Promise<void>
} {
  const { announce, clear, statusRegion } = useStatusAnnouncement(
    4000,
    'block text-xs text-status-success'
  )
  const [accessPending, setAccessPending] = useState(false)
  const [accessError, setAccessError] = useState<string | null>(null)
  const mountedRef = useMountedRef()

  // A generic stream grants discovery even when the saved device is stale.
  const openStreamAndRefreshDevices = useCallback(async (): Promise<void> => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach((track) => track.stop())
    await refreshDevices()
  }, [refreshDevices])

  const requestAccess = useCallback(async (): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return
    }
    clear()
    setAccessPending(true)
    setAccessError(null)
    const { error, grantedBySystem } = await openMicrophoneWithPermission(
      openStreamAndRefreshDevices,
      () => mountedRef.current
    )
    if (!mountedRef.current) {
      return
    }
    if (error !== null) {
      setAccessError(error)
    }
    if (grantedBySystem) {
      announce(
        translate('auto.components.settings.VoicePane.cd9fe37556', 'Microphone permission granted')
      )
    }
    setAccessPending(false)
  }, [announce, clear, mountedRef, openStreamAndRefreshDevices])

  return { accessPending, accessError, statusRegion, requestAccess }
}
