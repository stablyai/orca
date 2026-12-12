import type * as NodeOs from 'node:os'
import type { NetworkInterfaceInfo } from 'node:os'
import { describe, expect, it, vi } from 'vitest'

const osMock = vi.hoisted(() => {
  const interfaces: Record<string, NetworkInterfaceInfo[]> = {}
  return { interfaces }
})

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  networkInterfaces: () => osMock.interfaces
}))

import { createPairingDirectEndpointsReader } from './pairing-direct-endpoints'

const NO_MAC = '00:00:00:00:00:00'

function ipv4(address: string, mac = '3c:22:fb:12:34:56'): NetworkInterfaceInfo {
  return { address, netmask: '255.255.255.0', family: 'IPv4', mac, internal: false, cidr: null }
}

describe('createPairingDirectEndpointsReader', () => {
  it('lists LAN and other tunnels alongside the Tailscale address the QR picks', async () => {
    // Windows Tailscale and VPN adapters have no hardware address.
    osMock.interfaces = {
      'Wi-Fi': [ipv4('192.168.1.5')],
      docker0: [ipv4('172.17.0.1')],
      Tailscale: [ipv4('100.101.1.2', NO_MAC)],
      'OpenVPN Wintun': [ipv4('10.8.0.2', NO_MAC)]
    }
    const read = createPairingDirectEndpointsReader(
      () => 'ws://0.0.0.0:6768',
      async () => new Set<string>()
    )

    // Phones on Relay dial the other path from this list, so both must be in it.
    expect(await read()).toEqual([
      'ws://100.101.1.2:6768',
      'ws://192.168.1.5:6768',
      'ws://10.8.0.2:6768'
    ])
  })
})
