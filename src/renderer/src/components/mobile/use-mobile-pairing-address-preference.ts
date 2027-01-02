import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import {
  findSavedPairingInterface,
  readSavedPairingInterface,
  selectRefreshedNetworkAddress
} from './pairing/mobile-network-interface-selection'
import type { PairingNetworkInterface } from '#shared/remote-runtime/pairing/pairing-address-auto-selection'
import {
  useMobilePairingCustomAddress,
  useMobilePairingCustomAddresses
} from './use-mobile-pairing-custom-address'
import {
  addMobilePairingCustomAddress,
  removeMobilePairingCustomAddress
} from '#shared/remote-runtime/pairing/mobile-pairing-custom-address'
import { appStoreActions } from '@/store/actions'

function haveSameAddresses(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((address, index) => address === right[index])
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
  const updateSettings = appStoreActions.updateSettings
  const savedCustomAddress = useMobilePairingCustomAddress()
  const savedCustomAddresses = useMobilePairingCustomAddresses()
  const [selectedAddress, setSelectedAddress] = useState<string | undefined>(savedCustomAddress)
  const [selectedAddressIsCustom, setSelectedAddressIsCustom] = useState(
    savedCustomAddress !== undefined
  )
  const [customAddresses, setCustomAddresses] = useState(savedCustomAddresses)
  const selectedAddressRef = useRef(selectedAddress)
  const selectedAddressIsManualRef = useRef(savedCustomAddress !== undefined)
  const selectedAddressWasExplicitlySelectedRef = useRef(savedCustomAddress !== undefined)
  const hasResolvedAddressRef = useRef(false)
  const customAddressesRef = useRef(savedCustomAddresses)
  const observedCustomAddressRef = useRef(savedCustomAddress)
  const pendingCustomAddressWritesRef = useRef<(string | undefined)[]>([])

  const showAddress = useCallback(
    (address: string | undefined, kind: 'custom' | 'picked' | 'default'): void => {
      const isCustom = kind === 'custom'
      selectedAddressRef.current = address
      selectedAddressIsManualRef.current = isCustom
      selectedAddressWasExplicitlySelectedRef.current = kind !== 'default'
      setSelectedAddress(address)
      setSelectedAddressIsCustom(isCustom)
    },
    []
  )

  // Until the saved value echoes back, the last write still on its way counts as saved.
  const saveCustomAddress = useCallback(
    (customAddress: string | undefined): void => {
      const pendingWrites = pendingCustomAddressWritesRef.current
      const effectiveCustomAddress =
        pendingWrites.length > 0 ? pendingWrites.at(-1) : observedCustomAddressRef.current
      if (customAddress === effectiveCustomAddress) {
        return
      }
      pendingWrites.push(customAddress)
      if (!customAddress) {
        void updateSettings({ mobilePairingCustomAddress: null })
        return
      }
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
    },
    [updateSettings]
  )

  const selectAddressAfterRefresh = useCallback(
    (interfaces: readonly PairingNetworkInterface[]): void => {
      const hadResolvedAddress = hasResolvedAddressRef.current
      hasResolvedAddressRef.current = true
      // Read at refresh time: another window may have changed the pick since mount.
      const saved = selectedAddressIsManualRef.current
        ? null
        : readSavedPairingInterface(useAppStore.getState().settings?.mobilePairingInterface)
      const savedInterface = findSavedPairingInterface(saved, interfaces)
      if (saved && savedInterface && savedInterface.address !== saved.address) {
        void updateSettings({
          mobilePairingInterface: { name: savedInterface.name, address: savedInterface.address }
        })
      }
      const nextAddress =
        savedInterface?.address ??
        selectRefreshedNetworkAddress(
          selectedAddressRef.current,
          interfaces,
          selectedAddressIsManualRef.current,
          selectedAddressWasExplicitlySelectedRef.current
        )
      const nextIsExplicit = savedInterface !== undefined
      if (nextAddress === selectedAddressRef.current) {
        if (nextIsExplicit) {
          selectedAddressWasExplicitlySelectedRef.current = true
        }
        return
      }
      // Only the initial default resolution matches main’s minted address; later refreshes must re-mint.
      const invalidatesQr =
        hadResolvedAddress ||
        selectedAddressRef.current !== undefined ||
        (nextIsExplicit && nextAddress !== selectRefreshedNetworkAddress(undefined, interfaces))
      showAddress(nextAddress, nextIsExplicit ? 'picked' : 'default')
      if (invalidatesQr) {
        onSelectionInvalidated({ address: nextAddress, source: 'refresh' })
      }
    },
    [onSelectionInvalidated, showAddress, updateSettings]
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
      showAddress(address, isManual ? 'custom' : 'picked')
      const pickedInterface = isManual
        ? undefined
        : networkInterfaces.find((iface) => iface.address === address)
      void updateSettings({
        mobilePairingInterface: pickedInterface
          ? { name: pickedInterface.name, address: pickedInterface.address }
          : null
      })
      saveCustomAddress(isManual ? address : undefined)
      if (addressChanged) {
        onSelectionInvalidated({ address, source: 'user' })
      }
    },
    [networkInterfaces, onSelectionInvalidated, saveCustomAddress, showAddress, updateSettings]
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
      showAddress(nextAddress, 'default')
      pendingCustomAddressWritesRef.current.push(undefined)
      void updateSettings({
        mobilePairingCustomAddress: null,
        mobilePairingCustomAddresses: nextCustomAddresses
      })
      if (addressChanged) {
        hasResolvedAddressRef.current = true
        onSelectionInvalidated({ address: nextAddress, source: 'user' })
      }
    },
    [networkInterfaces, onSelectionInvalidated, showAddress, updateSettings]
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
    showAddress(nextAddress, savedCustomAddress === undefined ? 'default' : 'custom')
    if (addressChanged) {
      hasResolvedAddressRef.current = true
      onSelectionInvalidated({ address: nextAddress, source: 'external' })
    }
  }, [networkInterfaces, onSelectionInvalidated, savedCustomAddress, showAddress])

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
