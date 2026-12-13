import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { RuntimePairingInterface } from './runtime-pairing-link-state'

/** The addresses a pairing link can advertise, loaded on mount; only the latest load is applied. */
export function useRuntimePairingNetworkInterfaces(mountedRef: { current: boolean }): {
  networkInterfaces: RuntimePairingInterface[]
  refreshingNetworkInterfaces: boolean
  loadNetworkInterfaces: (options?: { showToastOnError?: boolean }) => Promise<void>
} {
  const [networkInterfaces, setNetworkInterfaces] = useState<RuntimePairingInterface[]>([])
  const [refreshingNetworkInterfaces, setRefreshingNetworkInterfaces] = useState(false)
  const loadIdRef = useRef(0)

  const loadNetworkInterfaces = useCallback(
    async (options: { showToastOnError?: boolean } = {}): Promise<void> => {
      const loadId = loadIdRef.current + 1
      loadIdRef.current = loadId
      if (mountedRef.current) {
        setRefreshingNetworkInterfaces(true)
      }
      try {
        const result = await window.api.mobile.listNetworkInterfaces()
        if (mountedRef.current && loadId === loadIdRef.current) {
          setNetworkInterfaces(result.interfaces)
        }
      } catch {
        if (mountedRef.current && loadId === loadIdRef.current && options.showToastOnError) {
          toast.error(
            translate(
              'auto.components.settings.RuntimePairingUrlGenerator.95b8be4cea',
              'Failed to refresh network interfaces.'
            )
          )
        }
      }
      // Why: no `finally`, which the React Compiler can't lower; the catch never rethrows.
      if (mountedRef.current && loadId === loadIdRef.current) {
        setRefreshingNetworkInterfaces(false)
      }
    },
    [mountedRef]
  )

  useEffect(() => {
    void loadNetworkInterfaces()
    return () => {
      loadIdRef.current += 1
    }
  }, [loadNetworkInterfaces])

  return { networkInterfaces, refreshingNetworkInterfaces, loadNetworkInterfaces }
}
