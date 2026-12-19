import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { EngineError } from '../contracts'

const TAILSCALE = new BlockList()
TAILSCALE.addSubnet('100.64.0.0', 10, 'ipv4')
TAILSCALE.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')
// 100.64/10 is also carrier NAT space, so the interface must be Tailscale's (macOS uses utun).
const TAILSCALE_INTERFACE = /^(utun\d+|tailscale)/i

/** Throws unless `host` is loopback or this machine's Tailscale address. */
export function requireBindAddress(host: string, interfaces = networkInterfaces()): void {
  if (host === '127.0.0.1' || host === '::1') {
    return
  }
  const family = isIP(host) === 6 ? 'ipv6' : 'ipv4'
  if (isIP(host) && !host.includes('%') && TAILSCALE.check(host, family)) {
    const wanted = new BlockList()
    wanted.addAddress(host, family)
    const assigned = Object.entries(interfaces).some(
      ([name, addresses]) =>
        TAILSCALE_INTERFACE.test(name) &&
        addresses?.some(
          (entry) =>
            isIP(entry.address) === isIP(host) && wanted.check(entry.address.split('%')[0], family)
        )
    )
    if (assigned) {
      return
    }
  }
  throw new EngineError(
    'invalid',
    `The engine only listens on 127.0.0.1 or this machine's Tailscale address, not "${host}"`
  )
}
