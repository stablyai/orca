import { useCallback, useEffect, useState } from 'react'
import { COMPUTER_USE_PERMISSION_REFRESH_EVENT } from '../feature-wall/setup/agent-capabilities/use-computer-use-permission-status'
import { getComputerUsePermissionSetupState } from './setup-guide-progress-readiness'

export function useSetupGuideComputerUsePermissions(enabled: boolean): {
  ready: boolean
  checked: boolean
  unavailable: boolean
} {
  const [ready, setReady] = useState(false)
  const [checked, setChecked] = useState(false)
  const [unavailable, setUnavailable] = useState(false)

  const readPermissions = useCallback(async (isStale: () => boolean): Promise<void> => {
    const status = await window.api.computerUsePermissions.getStatus().catch(() => null)
    if (isStale()) {
      return
    }
    const permissionState = getComputerUsePermissionSetupState(status)
    setChecked(true)
    setReady(permissionState.ready)
    setUnavailable(permissionState.unavailable)
  }, [])

  useEffect(() => {
    if (!enabled) {
      // Unavailable steps must clear stale permission state before readiness is derived.
      setChecked(false)
      setReady(false)
      setUnavailable(false)
      return
    }
    let stale = false
    const refresh = (): void => {
      void readPermissions(() => stale)
    }
    refresh()
    const handleFocus = (): void => {
      void refresh()
    }
    // Visibility alone (e.g. another app leaving full screen) must not launch the permission helper.
    window.addEventListener('focus', handleFocus)
    window.addEventListener(COMPUTER_USE_PERMISSION_REFRESH_EVENT, refresh)
    return () => {
      stale = true
      window.removeEventListener('focus', handleFocus)
      window.removeEventListener(COMPUTER_USE_PERMISSION_REFRESH_EVENT, refresh)
    }
  }, [enabled, readPermissions])

  return { ready, checked, unavailable }
}
