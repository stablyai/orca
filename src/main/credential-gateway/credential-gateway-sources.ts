import { BlockList, isIP } from 'node:net'

/** Comma-separated addresses or CIDR ranges allowed to connect to the credential gateway. */
export const CREDENTIAL_GATEWAY_ALLOW_SOURCES_ENV = 'ORCA_CREDENTIAL_GATEWAY_ALLOW_SOURCES'

export type GatewaySourceGuard = (remoteAddress: string) => boolean

function isLoopback(address: string): boolean {
  return address === '::1' || (isIP(address) === 4 && address.startsWith('127.'))
}

function addEntry(list: BlockList, entry: string): boolean {
  const [address, prefixText, extra] = entry.split('/')
  const family = isIP(address)
  if (family === 0 || extra !== undefined) {
    return false
  }
  const type = family === 4 ? 'ipv4' : 'ipv6'
  if (prefixText === undefined) {
    list.addAddress(address, type)
    return true
  }
  const prefix = /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : Number.NaN
  // A /0 would admit every source: leave the variable unset for that.
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > (family === 4 ? 32 : 128)) {
    return false
  }
  list.addSubnet(address, prefix, type)
  return true
}

/**
 * Pods of a worker pool reach the gateway from their node's address (SNAT), not their own, so a
 * firewall in front of it lists those nodes. This is the same list inside Orca: unset admits any
 * source, as before; set, only loopback and the listed ranges connect; invalid returns null.
 */
export function parseGatewayAllowedSources(
  value: string | undefined
): GatewaySourceGuard | null | undefined {
  const entries = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (entries.length === 0) {
    return undefined
  }
  const list = new BlockList()
  if (!entries.every((entry) => addEntry(list, entry))) {
    return null
  }
  return (remoteAddress) => {
    const address = remoteAddress.replace(/^::ffff:/i, '')
    const family = isIP(address)
    if (family === 0) {
      return false
    }
    return isLoopback(address) || list.check(address, family === 4 ? 'ipv4' : 'ipv6')
  }
}

/** The guard from the environment; null, after a warning, when the gateway must not start. */
export function gatewaySourceGuardFromEnv(
  env: NodeJS.ProcessEnv
): GatewaySourceGuard | null | undefined {
  const guard = parseGatewayAllowedSources(env[CREDENTIAL_GATEWAY_ALLOW_SOURCES_ENV])
  if (guard === null) {
    console.warn(
      `[credential-gateway] not started: ${CREDENTIAL_GATEWAY_ALLOW_SOURCES_ENV} must list addresses or CIDR ranges`
    )
  }
  return guard
}
