import { ADDRCONFIG, lookup as dnsLookup, type LookupAddress } from 'node:dns'
import * as net from 'node:net'
import type { BrowserNetworkTunnelOpen } from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'

const ATTEMPT_MS = 1_000
const STAGGER_MS = 250

// Match Node's preferred family, alternation and duplicate suppression.
function orderedAddresses(answers: LookupAddress[]): string[] {
  const first = new Set<string>()
  const second = new Set<string>()
  for (const { address, family } of answers) {
    if ((family === 4 || family === 6) && net.isIP(address) === family) {
      const group = family === answers[0]?.family ? first : second
      group.add(address)
    }
  }
  const other = second.values()
  const ordered: string[] = []
  for (const ip of first) {
    ordered.push(ip)
    const next = other.next()
    if (!next.done) {
      ordered.push(next.value)
    }
  }
  return [...ordered, ...other]
}

export function openConnectedSocket(
  endpoint: BrowserNetworkTunnelOpen,
  signal: AbortSignal,
  lookup?: net.LookupFunction
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const pending = new Map<net.Socket, NodeJS.Timeout | undefined>()
    let next: NodeJS.Timeout | undefined
    let latest: net.Socket

    function stop(): void {
      signal.removeEventListener('abort', abandon)
      clearTimeout(next)
      for (const [socket, timer] of pending) {
        clearTimeout(timer)
        socket.destroy()
      }
      pending.clear()
    }
    function abandon(): void {
      stop()
      reject(new Error('browser_tunnel_proxy_connect_abandoned'))
    }
    function dial(addresses: string[], index: number): void {
      const socket = net.connect({
        host: addresses[index],
        port: endpoint.port,
        allowHalfOpen: true,
        lookup
      })
      latest = socket
      const hasNext = index + 1 < addresses.length
      // Let slow handshakes finish while trying the next address. The tunnel bounds the last attempt.
      const deadline = hasNext
        ? setTimeout(
            () => socket.destroy(new Error('Browser tunnel connection timed out')),
            ATTEMPT_MS
          )
        : undefined
      pending.set(socket, deadline)
      if (hasNext) {
        next = setTimeout(() => dial(addresses, index + 1), STAGGER_MS)
      }
      socket.on('error', (error) => {
        clearTimeout(deadline)
        if (!pending.delete(socket)) {
          return
        }
        if (hasNext && socket === latest) {
          clearTimeout(next)
          dial(addresses, index + 1)
        } else if (!pending.size) {
          stop()
          reject(error)
        }
      })
      socket.once('connect', () => {
        clearTimeout(deadline)
        if (pending.delete(socket)) {
          stop()
          resolve(socket)
        }
      })
    }
    if (signal.aborted) {
      abandon()
      return
    }
    signal.addEventListener('abort', abandon, { once: true })
    if (net.isIP(endpoint.host) || !net.getDefaultAutoSelectFamily?.()) {
      dial([endpoint.host], 0)
      return
    }
    const resolveHost: net.LookupFunction = lookup ?? dnsLookup
    const hints = process.platform === 'win32' ? 0 : ADDRCONFIG
    resolveHost(endpoint.host, { all: true, hints }, (error, answers) => {
      if (signal.aborted) {
        return
      }
      const addresses = Array.isArray(answers) ? orderedAddresses(answers) : []
      if (error || !addresses.length) {
        stop()
        reject(error ?? new Error('No browser tunnel destination address'))
        return
      }
      dial(addresses, 0)
    })
  })
}
