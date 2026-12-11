import { describe, expect, it } from 'vitest'
import {
  findSavedPairingInterface,
  selectRefreshedNetworkAddress
} from './mobile-network-interface-selection'

const tun = { name: 'singbox_tun', address: '172.18.0.1', hasDefaultRoute: true, tunnel: true }
const wifi = { name: 'Wi-Fi', address: '192.168.0.103' }

describe('selectRefreshedNetworkAddress', () => {
  it('moves an auto-selected tunnel address to Wi-Fi once Wi-Fi is listed', () => {
    expect(selectRefreshedNetworkAddress(tun.address, [tun, wifi])).toBe(wifi.address)
  })

  it('keeps a tunnel address the user picked', () => {
    expect(selectRefreshedNetworkAddress(tun.address, [tun, wifi], false, true)).toBe(tun.address)
  })

  it('keeps a tunnel address when it is the only adapter', () => {
    expect(selectRefreshedNetworkAddress(tun.address, [tun])).toBe(tun.address)
  })
})

describe('findSavedPairingInterface', () => {
  const eth = { name: 'Ethernet', address: '10.0.0.5' }

  it('finds the saved adapter by address, else by name after a renumber', () => {
    expect(findSavedPairingInterface(eth, [wifi, eth])).toBe(eth)
    const renumbered = { name: 'Ethernet', address: '10.0.0.9' }
    expect(findSavedPairingInterface(eth, [wifi, renumbered])).toBe(renumbered)
  })

  it('never follows a tunnel by name, since unrelated VPNs reuse tunnel names', () => {
    const savedVpn = { name: 'utun4', address: '10.8.0.2' }
    const otherVpn = { name: 'utun4', address: '10.66.0.7', tunnel: true }
    expect(findSavedPairingInterface(savedVpn, [wifi, otherVpn])).toBeUndefined()
  })

  it('finds nothing while the saved adapter is unlisted', () => {
    expect(findSavedPairingInterface(eth, [wifi])).toBeUndefined()
    expect(findSavedPairingInterface(null, [wifi])).toBeUndefined()
  })
})
