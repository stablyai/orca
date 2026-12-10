import type * as NodeOs from 'node:os'
import type { NetworkInterfaceInfo } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { networkInterfacesMock } = vi.hoisted(() => ({
  networkInterfacesMock: vi.fn<() => NodeJS.Dict<NetworkInterfaceInfo[]>>()
}))

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  networkInterfaces: networkInterfacesMock
}))

import { getDefaultPairingAddress } from './pairing-network-interfaces'

function ipv4(address: string): NetworkInterfaceInfo {
  return {
    address,
    family: 'IPv4',
    internal: false,
    netmask: '255.255.0.0',
    mac: 'aa:bb:cc:dd:ee:ff',
    cidr: null
  }
}

describe('getPairingNetworkInterfaces', () => {
  beforeEach(() => {
    networkInterfacesMock.mockReset()
  })

  it('asks for the default route when two plain adapters tie, and advertises the route holder', async () => {
    // The reported split-tunnel setup: no Hyper-V, so only a tie can reveal which one the LAN reaches.
    networkInterfacesMock.mockReturnValue({
      SSLCon: [ipv4('192.0.2.97')],
      WLAN: [ipv4('198.51.100.25')]
    })
    const routeNames = vi.fn(async () => new Set(['WLAN']))

    await expect(getDefaultPairingAddress('0.0.0.0', routeNames)).resolves.toBe('198.51.100.25')
    expect(routeNames).toHaveBeenCalledTimes(1)
  })

  it('skips the route lookup when one adapter cannot lose a tie', async () => {
    networkInterfacesMock.mockReturnValue({ WLAN: [ipv4('198.51.100.25')] })
    const routeNames = vi.fn(async () => new Set<string>())

    await expect(getDefaultPairingAddress('0.0.0.0', routeNames)).resolves.toBe('198.51.100.25')
    expect(routeNames).not.toHaveBeenCalled()
  })

  it('skips the route lookup when a tailnet address wins every tie', async () => {
    networkInterfacesMock.mockReturnValue({
      Tailscale: [ipv4('100.101.102.103')],
      WLAN: [ipv4('198.51.100.25')]
    })
    const routeNames = vi.fn(async () => new Set<string>())

    await expect(getDefaultPairingAddress('0.0.0.0', routeNames)).resolves.toBe('100.101.102.103')
    expect(routeNames).not.toHaveBeenCalled()
  })

  it('keeps a tunnel out of the tie and advertises the real adapter', async () => {
    networkInterfacesMock.mockReturnValue({
      singbox_tun: [ipv4('172.18.0.1')],
      WLAN: [ipv4('198.51.100.25')]
    })

    await expect(
      getDefaultPairingAddress('0.0.0.0', async () => new Set(['singbox_tun']))
    ).resolves.toBe('198.51.100.25')
  })
})
