import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  addMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '../../../../shared/remote-runtime/pairing/mobile-pairing-custom-address'

export function useMobilePairingCustomAddress(): string | undefined {
  const savedAddress = useAppStoreKey(
    'settings',
    (settings) => settings?.mobilePairingCustomAddress
  )
  return normalizeMobilePairingCustomAddress(savedAddress) ?? undefined
}

export function useMobilePairingCustomAddresses(): string[] {
  const savedAddresses = useAppStoreKey(
    'settings',
    (settings) => settings?.mobilePairingCustomAddresses
  )
  const savedAddress = useAppStoreKey(
    'settings',
    (settings) => settings?.mobilePairingCustomAddress
  )
  return useMemo(() => {
    const normalized = normalizeMobilePairingCustomAddresses(savedAddresses)
    return typeof savedAddress === 'string'
      ? addMobilePairingCustomAddress(normalized, savedAddress)
      : normalized
  }, [savedAddress, savedAddresses])
}
