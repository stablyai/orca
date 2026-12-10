import { describe, expect, it } from 'vitest'
import { selectRefreshedNetworkAddress } from './mobile-network-interface-selection'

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
