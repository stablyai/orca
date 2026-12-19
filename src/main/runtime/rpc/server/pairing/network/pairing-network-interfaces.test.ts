import type * as NodeOs from 'node:os'
import type { NetworkInterfaceInfo } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const osMock = vi.hoisted(() => {
  const interfaces: Record<string, NetworkInterfaceInfo[]> = {}
  return { interfaces }
})

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  networkInterfaces: () => osMock.interfaces
}))

import {
  getDefaultPairingAddress,
  getPairingNetworkInterfaces,
  isTunnelPairingInterface
} from './pairing-network-interfaces'

const NO_MAC = '00:00:00:00:00:00'

function ipv4(address: string, mac = '3c:22:fb:12:34:56'): NetworkInterfaceInfo {
  return { address, netmask: '255.255.255.0', family: 'IPv4', mac, internal: false, cidr: null }
}

function ipv6(address: string, mac = '3c:22:fb:12:34:56'): NetworkInterfaceInfo {
  return {
    address,
    netmask: 'ffff:ffff:ffff:ffff::',
    family: 'IPv6',
    mac,
    internal: false,
    cidr: null,
    scopeid: 0
  }
}

describe('isTunnelPairingInterface', () => {
  it('flags adapters without a hardware address and known VPN names', () => {
    expect(isTunnelPairingInterface('My Office', NO_MAC)).toBe(true)
    for (const name of ['singbox_tun', 'utun4', 'wg0', 'OpenVPN Wintun', 'ztks5abcde']) {
      expect(isTunnelPairingInterface(name, '02:50:41:00:00:01')).toBe(true)
    }
  })

  it('keeps real Wi-Fi and Ethernet adapters', () => {
    for (const name of [
      'Wi-Fi',
      'Ethernet 2',
      'en0',
      'eth0',
      'wlan0',
      'enp3s0',
      'ztest',
      'Xray-Lab LAN'
    ]) {
      expect(isTunnelPairingInterface(name, '3c:22:fb:12:34:56')).toBe(false)
    }
  })
})

describe('getDefaultPairingAddress', () => {
  const noDefaultRoutes = async (): Promise<ReadonlySet<string>> => new Set()

  beforeEach(() => {
    osMock.interfaces = {}
  })

  it('advertises Wi-Fi over a TUN adapter that is listed first and holds the default route', async () => {
    osMock.interfaces = {
      singbox_tun: [ipv4('172.18.0.1', NO_MAC)],
      'vEthernet (Default Switch)': [ipv4('172.30.16.1')],
      'Wi-Fi': [ipv4('192.168.0.103')]
    }
    const defaultRoutes = async (): Promise<ReadonlySet<string>> => new Set(['singbox_tun'])

    expect(await getDefaultPairingAddress('0.0.0.0', defaultRoutes)).toBe('192.168.0.103')
    expect(
      (await getPairingNetworkInterfaces('0.0.0.0', defaultRoutes)).map((iface) => iface.name)
    ).toEqual(['Wi-Fi', 'singbox_tun', 'vEthernet (Default Switch)'])
  })

  it('still advertises a tunnel when it is the only reachable adapter', async () => {
    osMock.interfaces = { wg0: [ipv4('10.8.0.2', NO_MAC)], docker0: [ipv4('172.17.0.1')] }

    expect(await getDefaultPairingAddress('0.0.0.0', noDefaultRoutes)).toBe('10.8.0.2')
  })

  it('keeps preferring a tailnet address on a Tailscale adapter', async () => {
    osMock.interfaces = {
      en0: [ipv4('192.168.0.102')],
      utun3: [ipv4('100.101.102.103', NO_MAC), ipv6('fd7a:115c:a1e0::9a01:6667', NO_MAC)]
    }

    expect(await getDefaultPairingAddress('0.0.0.0', noDefaultRoutes)).toBe('100.101.102.103')
  })

  it("treats a utun in 100.64/10 without Tailscale's IPv6 as a tunnel, as Twingate is", async () => {
    osMock.interfaces = {
      utun4: [ipv4('100.96.0.2', NO_MAC)],
      'Wi-Fi': [ipv4('192.168.0.103')]
    }

    expect(await getDefaultPairingAddress('0.0.0.0', noDefaultRoutes)).toBe('192.168.0.103')
  })

  it('ranks by adapter class before address family', async () => {
    osMock.interfaces = {
      docker0: [ipv4('172.17.0.1')],
      wg0: [ipv6('fd00:8::2', NO_MAC), ipv4('10.8.0.2', NO_MAC)],
      'Wi-Fi': [ipv6('fd12:3456::103')]
    }

    expect(
      (await getPairingNetworkInterfaces('::', noDefaultRoutes)).map((iface) => iface.address)
    ).toEqual(['fd12:3456::103', '10.8.0.2', 'fd00:8::2', '172.17.0.1'])
  })

  it('ranks Wi-Fi ahead of an adapter without a hardware address', async () => {
    osMock.interfaces = { wwan0: [ipv4('10.42.0.5', NO_MAC)], 'Wi-Fi': [ipv4('192.168.0.103')] }

    expect(await getDefaultPairingAddress('0.0.0.0', noDefaultRoutes)).toBe('192.168.0.103')
  })

  it('asks for the default route when two plain adapters tie, and advertises the route holder', async () => {
    // No Hyper-V, so only a tie can reveal which adapter the LAN reaches.
    osMock.interfaces = {
      Ethernet: [ipv4('192.0.2.97')],
      WLAN: [ipv4('198.51.100.25')]
    }
    const routeNames = vi.fn(async () => new Set(['WLAN']))

    await expect(getDefaultPairingAddress('0.0.0.0', routeNames)).resolves.toBe('198.51.100.25')
    expect(routeNames).toHaveBeenCalledTimes(1)
  })

  it('skips the route lookup when one adapter cannot lose a tie', async () => {
    osMock.interfaces = { WLAN: [ipv4('198.51.100.25')] }
    const routeNames = vi.fn(async () => new Set<string>())

    await expect(getDefaultPairingAddress('0.0.0.0', routeNames)).resolves.toBe('198.51.100.25')
    expect(routeNames).not.toHaveBeenCalled()
  })

  it('skips the route lookup when a tailnet address wins every tie', async () => {
    osMock.interfaces = {
      Tailscale: [ipv4('100.101.102.103', NO_MAC)],
      WLAN: [ipv4('198.51.100.25')]
    }
    const routeNames = vi.fn(async () => new Set<string>())

    await expect(getDefaultPairingAddress('0.0.0.0', routeNames)).resolves.toBe('100.101.102.103')
    expect(routeNames).not.toHaveBeenCalled()
  })

  it('keeps a tunnel out of the tie and advertises the real adapter', async () => {
    osMock.interfaces = {
      singbox_tun: [ipv4('172.18.0.1', NO_MAC)],
      WLAN: [ipv4('198.51.100.25')]
    }

    await expect(
      getDefaultPairingAddress('0.0.0.0', async () => new Set(['singbox_tun']))
    ).resolves.toBe('198.51.100.25')
  })
})
