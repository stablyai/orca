import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePublishedMachineName } from '../../../machine-identity/use-published-machine-name'

/** This computer's published name and runtime id; servers that dial it report that id. */
export function useThisMachineIdentity(): { name: string | null; runtimeId: string | null } {
  const machineName = useAppStoreKey('settings', (settings) => settings?.machineName ?? '')
  const name = usePublishedMachineName(machineName)
  const [runtimeId, setRuntimeId] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    const getStatus = window.api.runtime?.getStatus
    if (!getStatus) {
      return
    }
    void getStatus()
      .then((status) => {
        if (!cancelled) {
          setRuntimeId(status.runtimeId)
        }
      })
      .catch(() => {
        // Without it, a server dialing this computer reads as an unsaved machine.
      })
    return () => {
      cancelled = true
    }
  }, [])
  return { name, runtimeId }
}
