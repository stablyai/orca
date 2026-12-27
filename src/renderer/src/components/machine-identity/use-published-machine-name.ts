import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeMachineName } from '../../../../shared/remote-runtime/host-metadata/machine-name'

// Shown at once by the next reader, which still asks again.
let lastDetectedName: string | null = null

/** Saved overrides already reached main; query runtime only for the detected name to avoid stale echoes. */
export function usePublishedMachineName(savedOverride: string, enabled = true): string | null {
  const override = normalizeMachineName(savedOverride)
  const [detectedName, setDetectedName] = useState(lastDetectedName)

  useEffect(() => {
    if (override || !enabled) {
      return
    }
    let cancelled = false
    const getRuntimeStatus = window.api.runtime?.getStatus
    if (!getRuntimeStatus) {
      return
    }
    void getRuntimeStatus()
      .then((status) => {
        const detected = normalizeMachineName(status.machineName)
        if (detected) {
          lastDetectedName = detected
          if (!cancelled) {
            setDetectedName(detected)
          }
        }
      })
      .catch(() => {
        // The settings screen remains usable when the runtime is still starting.
      })
    return () => {
      cancelled = true
    }
  }, [override, enabled])

  return override || detectedName
}

/** This computer's name as other computers see it: the Settings rename, else the detected one. */
export function useThisComputerName(): string | null {
  return usePublishedMachineName(
    useAppStoreKey('settings', (settings) => settings?.machineName ?? '')
  )
}
