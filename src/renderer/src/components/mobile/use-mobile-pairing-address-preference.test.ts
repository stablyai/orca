// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { PairingInterfaceChoice } from '../../../../shared/remote-runtime/pairing/pairing-interface-settings'
import { useMobilePairingAddressPreference } from './use-mobile-pairing-address-preference'

const wifi = { name: 'Wi-Fi', address: '192.168.0.103' }
const eth = { name: 'Ethernet', address: '10.0.0.5' }

const updateSettings = vi.fn(async () => {})

function renderPreference(saved: PairingInterfaceChoice | null) {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the mobile pairing address settings
    settings: { mobilePairingInterface: saved } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only calls updateSettings with a partial
    updateSettings: updateSettings as never
  })
  const onSelectionInvalidated = vi.fn()
  const hook = renderHook(
    ({ interfaces }) =>
      useMobilePairingAddressPreference({ networkInterfaces: interfaces, onSelectionInvalidated }),
    { initialProps: { interfaces: [wifi, eth] } }
  )
  return { hook, onSelectionInvalidated }
}

describe('useMobilePairingAddressPreference saved adapter', () => {
  beforeEach(() => updateSettings.mockClear())

  it('restores the saved adapter once discovery lists it and re-mints the default QR', () => {
    const { hook, onSelectionInvalidated } = renderPreference(eth)
    expect(hook.result.current.selectedAddress).toBeUndefined()

    act(() => hook.result.current.selectAddressAfterRefresh([wifi, eth]))

    expect(hook.result.current.selectedAddress).toBe(eth.address)
    expect(onSelectionInvalidated).toHaveBeenCalledWith({ address: eth.address, source: 'refresh' })
  })

  it('persists an adapter the user picks', () => {
    const { hook } = renderPreference(null)

    act(() => hook.result.current.selectAddress(eth.address))

    expect(updateSettings).toHaveBeenCalledWith({ mobilePairingInterface: eth })
  })

  it('uses the default while the saved adapter is gone', () => {
    const { hook, onSelectionInvalidated } = renderPreference(eth)

    act(() => hook.result.current.selectAddressAfterRefresh([wifi]))

    expect(hook.result.current.selectedAddress).toBe(wifi.address)
    expect(onSelectionInvalidated).not.toHaveBeenCalled()
  })

  it('follows the saved adapter by name after it is renumbered', () => {
    const { hook } = renderPreference(eth)
    const renumbered = { name: 'Ethernet', address: '10.0.0.9' }

    act(() => hook.result.current.selectAddressAfterRefresh([wifi, renumbered]))

    expect(hook.result.current.selectedAddress).toBe(renumbered.address)
    expect(updateSettings).toHaveBeenCalledWith({ mobilePairingInterface: renumbered })
  })

  it("leaves main's default in place when discovery finds nothing", () => {
    const { hook, onSelectionInvalidated } = renderPreference(eth)

    act(() => hook.result.current.selectAddressAfterRefresh([]))

    expect(hook.result.current.selectedAddress).toBeUndefined()
    expect(onSelectionInvalidated).not.toHaveBeenCalled()
  })

  it('uses the pick saved by another window after mount', () => {
    const { hook } = renderPreference(null)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the mobile pairing address settings
    act(() => useAppStore.setState({ settings: { mobilePairingInterface: eth } as never }))

    act(() => hook.result.current.selectAddressAfterRefresh([wifi, eth]))

    expect(hook.result.current.selectedAddress).toBe(eth.address)
  })
})
