import { useEffect, useState } from 'react'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentAddresses } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environment-addresses'

/** Where this server can be reached and which address is in use; null when there is no choice. */
export function useServerAddresses({
  id,
  pairingRevision
}: PublicKnownRuntimeEnvironment): RuntimeEnvironmentAddresses | null {
  const [addresses, setAddresses] = useState<RuntimeEnvironmentAddresses | null>(null)
  useEffect(() => {
    const api = window.api.runtimeEnvironments
    let current = true
    const stop = api.onAddressesChanged?.((next) => {
      if (next.environmentId === id) {
        setAddresses(next)
      }
    })
    void api.getAddresses?.({ selector: id }).then(
      (next) => {
        if (current) {
          setAddresses(next)
        }
      },
      // A server removed meanwhile has no addresses to show.
      () => {}
    )
    return () => {
      current = false
      stop?.()
    }
    // A new pairing can change which addresses apply.
  }, [id, pairingRevision])
  return addresses
}
