import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { selectRefreshedNetworkAddress } from './pairing/mobile-network-interface-selection'
import type { PairingNetworkInterface } from '../../../../shared/remote-runtime/pairing/pairing-address-auto-selection'
import {
  useMobilePairingCustomAddress,
  useMobilePairingCustomAddresses
} from './use-mobile-pairing-custom-address'
import {
  addMobilePairingCustomAddress,
  removeMobilePairingCustomAddress
} from '../../../../shared/remote-runtime/pairing/mobile-pairing-custom-address'

function haveSameAddresses(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((address, index) => address === right[index])
}

function readSavedMobilePairingInterfaceAddress(saved: unknown): string | undefined {
  if (typeof saved !== 'object' || saved === null || !('address' in saved)) {
    return undefined
  }
  return typeof saved.address === 'string' && saved.address ? saved.address : undefined
}

export type MobilePairingAddressChange = {
  address: string | undefined
  source: 'external' | 'refresh' | 'user'
}

export function useMobilePairingAddressPreference(args: {
  networkInterfaces: readonly PairingNetworkInterface[]
  onSelectionInvalidated: (change: MobilePairingAddressChange) => void
}): {
  selectedAddress: string | undefined
  selectedAddressIsCustom: boolean
  customAddresses: readonly string[]
  selectAddress: (address: string) => void
  selectCustomAddress: (address: string) => void
  removeCustomAddress: (address: string) => void
  selectAddressAfterRefresh: (interfaces: readonly PairingNetworkInterface[]) => void
} {
  const { networkInterfaces, onSelectionInvalidated } = args
  const updateSettings = useAppStore((state) => state.updateSettings)
  const savedCustomAddress = useMobilePairingCustomAddress()
  const savedCustomAddresses = useMobilePairingCustomAddresses()
  // Read once: the saved pick seeds the first selection, and refresh drops it if the adapter is gone.
  const [savedInterfaceAddress] = useState(() =>
    readSavedMobilePairingInterfaceAddress(useAppStore.getState().settings?.mobilePairingInterface)
  )
  const initialAddress = savedCustomAddress ?? savedInterfaceAddress
  const [selectedAddress, setSelectedAddress] = useState<string | undefined>(initialAddress)
  const [selectedAddressIsCustom, setSelectedAddressIsCustom] = useState(
    savedCustomAddress !== undefined
  )
  const [customAddresses, setCustomAddresses] = useState(savedCustomAddresses)
  const selectedAddressRef = useRef(selectedAddress)
  const selectedAddressIsManualRef = useRef(savedCustomAddress !== undefined)
  const selectedAddressWasExplicitlySelectedRef = useRef(initialAddress !== undefined)
  const customAddressesRef = useRef(savedCustomAddresses)
  const observedCustomAddressRef = useRef(savedCustomAddress)
  const pendingCustomAddressWritesRef = useRef<(string | undefined)[]>([])

  const selectAddressAfterRefresh = useCallback(
    (interfaces: readonly PairingNetworkInterface[]): void => {
      const nextAddress = selectRefreshedNetworkAddress(
        selectedAddressRef.current,
        interfaces,
        selectedAddressIsManualRef.current,
        selectedAddressWasExplicitlySelectedRef.current
      )
      if (nextAddress === selectedAddressRef.current) {
        return
      }
      // The first default resolution matches main’s minted address; invalidating would discard a valid QR.
      const hadSelection = selectedAddressRef.current !== undefined
      selectedAddressRef.current = nextAddress
      selectedAddressIsManualRef.current = false
      selectedAddressWasExplicitlySelectedRef.current = false
      setSelectedAddress(nextAddress)
      setSelectedAddressIsCustom(false)
      if (hadSelection) {
        onSelectionInvalidated({ address: nextAddress, source: 'refresh' })
      }
    },
    [onSelectionInvalidated]
  )

  const commitAddress = useCallback(
    (address: string, isManual: boolean): void => {
      const addressChanged = selectedAddressRef.current !== address
      if (
        !addressChanged &&
        selectedAddressIsManualRef.current === isManual &&
        selectedAddressWasExplicitlySelectedRef.current
      ) {
        return
      }
      selectedAddressRef.current = address
      selectedAddressIsManualRef.current = isManual
      selectedAddressWasExplicitlySelectedRef.current = true
      setSelectedAddress(address)
      setSelectedAddressIsCustom(isManual)
      const pickedInterface = isManual
        ? undefined
        : networkInterfaces.find((iface) => iface.address === address)
      void updateSettings({
        mobilePairingInterface: pickedInterface
          ? { name: pickedInterface.name, address: pickedInterface.address }
          : null
      })
      const customAddress = isManual ? address : undefined
      const pendingWrites = pendingCustomAddressWritesRef.current
      const effectiveCustomAddress =
        pendingWrites.length > 0 ? pendingWrites.at(-1) : observedCustomAddressRef.current
      if (customAddress !== effectiveCustomAddress) {
        pendingWrites.push(customAddress)
        if (customAddress) {
          const nextCustomAddresses = addMobilePairingCustomAddress(
            customAddressesRef.current,
            customAddress
          )
          customAddressesRef.current = nextCustomAddresses
          setCustomAddresses(nextCustomAddresses)
          void updateSettings({
            mobilePairingCustomAddress: customAddress,
            mobilePairingCustomAddresses: nextCustomAddresses
          })
        } else {
          void updateSettings({ mobilePairingCustomAddress: null })
        }
      }
      if (addressChanged) {
        onSelectionInvalidated({ address, source: 'user' })
      }
    },
    [networkInterfaces, onSelectionInvalidated, updateSettings]
  )

  const selectAddress = useCallback(
    (address: string): void => {
      commitAddress(address, !networkInterfaces.some((iface) => iface.address === address))
    },
    [commitAddress, networkInterfaces]
  )

  const selectCustomAddress = useCallback(
    (address: string): void => commitAddress(address, true),
    [commitAddress]
  )

  const removeCustomAddress = useCallback(
    (address: string): void => {
      const nextCustomAddresses = removeMobilePairingCustomAddress(
        customAddressesRef.current,
        address
      )
      if (haveSameAddresses(nextCustomAddresses, customAddressesRef.current)) {
        return
      }
      customAddressesRef.current = nextCustomAddresses
      setCustomAddresses(nextCustomAddresses)
      const removingSelection =
        selectedAddressIsManualRef.current && selectedAddressRef.current === address
      if (!removingSelection) {
        void updateSettings({ mobilePairingCustomAddresses: nextCustomAddresses })
        return
      }
      const nextAddress = selectRefreshedNetworkAddress(undefined, networkInterfaces)
      const addressChanged = selectedAddressRef.current !== nextAddress
      selectedAddressRef.current = nextAddress
      selectedAddressIsManualRef.current = false
      selectedAddressWasExplicitlySelectedRef.current = false
      setSelectedAddress(nextAddress)
      setSelectedAddressIsCustom(false)
      pendingCustomAddressWritesRef.current.push(undefined)
      void updateSettings({
        mobilePairingCustomAddress: null,
        mobilePairingCustomAddresses: nextCustomAddresses
      })
      if (addressChanged) {
        onSelectionInvalidated({ address: nextAddress, source: 'user' })
      }
    },
    [networkInterfaces, onSelectionInvalidated, updateSettings]
  )

  useEffect(() => {
    if (savedCustomAddress === observedCustomAddressRef.current) {
      return
    }
    observedCustomAddressRef.current = savedCustomAddress
    const pendingWrites = pendingCustomAddressWritesRef.current
    const acknowledgedWriteIndex = pendingWrites.indexOf(savedCustomAddress)
    if (acknowledgedWriteIndex !== -1) {
      pendingWrites.splice(0, acknowledgedWriteIndex + 1)
      return
    }
    pendingWrites.length = 0
    const nextAddress =
      savedCustomAddress ?? selectRefreshedNetworkAddress(undefined, networkInterfaces)
    const addressChanged = selectedAddressRef.current !== nextAddress
    selectedAddressRef.current = nextAddress
    selectedAddressIsManualRef.current = savedCustomAddress !== undefined
    selectedAddressWasExplicitlySelectedRef.current = savedCustomAddress !== undefined
    setSelectedAddress(nextAddress)
    setSelectedAddressIsCustom(savedCustomAddress !== undefined)
    if (addressChanged) {
      onSelectionInvalidated({ address: nextAddress, source: 'external' })
    }
  }, [networkInterfaces, onSelectionInvalidated, savedCustomAddress])

  useEffect(() => {
    if (pendingCustomAddressWritesRef.current.length > 0) {
      return
    }
    if (haveSameAddresses(savedCustomAddresses, customAddressesRef.current)) {
      return
    }
    customAddressesRef.current = savedCustomAddresses
    setCustomAddresses(savedCustomAddresses)
  }, [savedCustomAddresses])

  return {
    selectedAddress,
    selectedAddressIsCustom,
    customAddresses,
    selectAddress,
    selectCustomAddress,
    removeCustomAddress,
    selectAddressAfterRefresh
  }
}
