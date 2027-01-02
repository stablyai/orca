import { ADDRCONFIG, lookup as dnsLookup, type LookupAddress } from 'node:dns'
import * as net from 'node:net'
import type { BrowserNetworkTunnelOpen } from '../../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'

const ATTEMPT_MS = 1_000
const STAGGER_MS = 250
// Admission already grants one socket per stream. Bound only the overlapping attempts across tunnels.
const MAX_EXTRA_SOCKETS = 32
let extraSockets = 0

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
  lookup?: net.LookupFunction,
  serialAttemptMs = ATTEMPT_MS
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const pending = new Map<net.Socket, NodeJS.Timeout | undefined>()
    let latest: net.Socket

    function release(socket: net.Socket): boolean {
      clearTimeout(pending.get(socket))
      if (!pending.delete(socket)) {
        return false
      }
      if (pending.size) {
        extraSockets--
      }
      return true
    }

    function stop(): void {
      signal.removeEventListener('abort', abandon)
      for (const socket of pending.keys()) {
        release(socket)
        socket.destroy()
      }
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
      if (pending.size) {
        extraSockets++
      }
      function stagger(): void {
        const overlap = extraSockets < MAX_EXTRA_SOCKETS
        // At capacity, keep this route's previous per-address timeout.
        const wait = (overlap ? ATTEMPT_MS : serialAttemptMs) - STAGGER_MS
        const expire = (): void => {
          socket.destroy(new Error('Browser tunnel connection timed out'))
        }
        if (wait <= 0) {
          expire()
          return
        }
        pending.set(socket, setTimeout(expire, wait))
        if (overlap) {
          dial(addresses, index + 1)
        }
      }
      pending.set(socket, hasNext ? setTimeout(stagger, STAGGER_MS) : undefined)
      socket.on('error', (error) => {
        if (!release(socket)) {
          return
        }
        if (hasNext && socket === latest) {
          dial(addresses, index + 1)
        } else if (!pending.size) {
          stop()
          reject(error)
        }
      })
      socket.once('connect', () => {
        if (release(socket)) {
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
