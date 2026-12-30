import { useEffect, useState } from 'react'

export const COMPUTER_USE_PERMISSION_REFRESH_EVENT = 'orca:refresh-computer-use-permissions'

export type ComputerUsePermissionSetupStatus = {
  ready: boolean
  checking: boolean
  failed: boolean
  unavailableReason: string | null
}

const CHECKING_STATUS: ComputerUsePermissionSetupStatus = {
  ready: false,
  checking: true,
  failed: false,
  unavailableReason: null
}
const IDLE_STATUS: ComputerUsePermissionSetupStatus = { ...CHECKING_STATUS, checking: false }

export function useComputerUsePermissionStatus(enabled: boolean): ComputerUsePermissionSetupStatus {
  const [status, setStatus] = useState<ComputerUsePermissionSetupStatus | null>(null)

  useEffect(() => {
    if (!enabled) {
      setStatus(null)
      return
    }

    let stale = false
    const refresh = (): void => {
      window.api.computerUsePermissions
        .getStatus()
        .then((next) => {
          if (stale) {
            return
          }
          setStatus({
            ready:
              next.helperUnavailableReason === null &&
              next.permissions.every((permission) => permission.status !== 'not-granted'),
            checking: false,
            failed: false,
            unavailableReason: next.helperUnavailableReason
          })
        })
        .catch(() => {
          if (stale) {
            return
          }
          setStatus({ ready: false, checking: false, failed: true, unavailableReason: null })
        })
    }

    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener(COMPUTER_USE_PERMISSION_REFRESH_EVENT, refresh)
    return () => {
      stale = true
      window.removeEventListener('focus', refresh)
      window.removeEventListener(COMPUTER_USE_PERMISSION_REFRESH_EVENT, refresh)
    }
  }, [enabled])

  return status ?? (enabled ? CHECKING_STATUS : IDLE_STATUS)
}
