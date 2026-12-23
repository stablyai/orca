import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import process from 'node:process'

export type LinuxLoopbackTcpListenerDeps = {
  platform?: NodeJS.Platform
  readFile?: (path: string, encoding: BufferEncoding) => string
  procNetPaths?: readonly [ipv4Path: string, ipv6Path: string]
}

const DEFAULT_PROC_NET_PATHS: readonly [string, string] = ['/proc/net/tcp', '/proc/net/tcp6']

/**
 * Returns true only when we can prove on Linux that no socket in the current network namespace
 * is listening (`0A` / `TCP_LISTEN`) on `port` for a local/loopback target host.
 *
 * Used when a TCP connect to a loopback endpoint times out (e.g. WSL2 `networkingMode=mirrored`,
 * where connecting to a closed loopback port hangs instead of returning `ECONNREFUSED`).
 * Fails closed (`false`) on non-Linux, non-loopback hosts, invalid ports, unreadable or
 * malformed `/proc/net/tcp*` tables, or whenever any listening socket exists on `port`.
 */
export function hasNoLinuxLoopbackTcpListener(
  host: string,
  port: number,
  deps: LinuxLoopbackTcpListenerDeps = {}
): boolean {
  if ((deps.platform ?? process.platform) !== 'linux') {
    return false
  }
  const lower = host.toLowerCase()
  const isLoopback =
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower === '::' ||
    (isIPv4(lower) && lower.startsWith('127.'))
  if (!isLoopback || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return false
  }
  const hexPort = port.toString(16).toUpperCase().padStart(4, '0')
  const read = deps.readFile ?? readFileSync
  const [ipv4Path, ipv6Path] = deps.procNetPaths ?? DEFAULT_PROC_NET_PATHS
  let sawAnyTable = false
  for (const table of [ipv4Path, ipv6Path]) {
    let raw: string
    try {
      raw = read(table, 'utf8')
    } catch (error) {
      // `/proc/net/tcp6` does not exist when IPv6 is disabled; any other failure fails closed.
      if (table === ipv6Path && (error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        continue
      }
      return false
    }
    const lines = raw.split(/\r?\n/u)
    if (!lines[0] || !lines[0].includes('local_address')) {
      return false
    }
    sawAnyTable = true
    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i]!.trim().split(/\s+/u)
      if (cols.length < 4) {
        continue
      }
      const local = cols[1]!
      const state = cols[3]!
      const colon = local.lastIndexOf(':')
      if (colon === -1) {
        continue
      }
      if (state.toUpperCase() === '0A' && local.slice(colon + 1).toUpperCase() === hexPort) {
        return false
      }
    }
  }
  return sawAnyTable
}
