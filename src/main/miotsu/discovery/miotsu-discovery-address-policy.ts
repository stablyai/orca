import { isIP } from 'node:net'
import { isLoopbackHostname } from '../../../shared/saelix-connect/discovery-url'
import type { MiotsuConnectionError } from '../../../shared/miotsu/miotsu-connection-error'
import { classifyMiotsuAddress } from './miotsu-discovery-address'

export type MiotsuAddressResolver = (hostname: string) => Promise<readonly string[]>

export type MiotsuPinnedAddressesResult =
  | { ok: true; addresses: readonly string[] }
  | { ok: false; error: MiotsuConnectionError }

/**
 * Resolves once per host and reuses the answer for every request to that host. Addresses that are
 * link-local, metadata, reserved, or loopback behind a non-literal name are never connected to.
 */
export async function pinnedAddressesFor(input: {
  url: URL
  firstOrigin: string
  confirmedOrigins: ReadonlySet<string>
  allowLoopbackHttp: boolean
  resolve: MiotsuAddressResolver
  pinnedByHost: Map<string, readonly string[]>
}): Promise<MiotsuPinnedAddressesResult> {
  const { url, pinnedByHost } = input
  let addresses = pinnedByHost.get(url.hostname)
  if (addresses === undefined) {
    try {
      addresses = await input.resolve(bareHostname(url.hostname))
    } catch {
      return {
        ok: false,
        error: { code: 'discovery_unreachable', message: 'the instance host did not resolve' }
      }
    }
    if (addresses.length === 0) {
      return {
        ok: false,
        error: {
          code: 'manifest_redirect_address_rejected',
          message: 'the instance host resolved to no address'
        }
      }
    }
    pinnedByHost.set(url.hostname, addresses)
  }
  for (const address of addresses) {
    const rejected = rejectAddressReason(url, address, input)
    if (rejected !== null) {
      return {
        ok: false,
        error: {
          code: 'manifest_redirect_address_rejected',
          message: rejected,
          path: address
        }
      }
    }
  }
  return { ok: true, addresses }
}

function rejectAddressReason(
  url: URL,
  address: string,
  input: Pick<
    Parameters<typeof pinnedAddressesFor>[0],
    'firstOrigin' | 'confirmedOrigins' | 'allowLoopbackHttp'
  >
): string | null {
  const classification = classifyMiotsuAddress(address)
  if (classification === 'invalid') {
    return 'the instance host resolved to an unusable address'
  }
  if (classification === 'metadata' || classification === 'link-local') {
    return 'link-local and metadata addresses are never valid discovery targets'
  }
  if (classification === 'reserved') {
    return 'reserved addresses are not valid discovery targets'
  }
  if (classification === 'loopback') {
    if (!isLoopbackHostname(url.hostname)) {
      return 'a non-literal loopback hostname resolved to loopback'
    }
    return url.protocol === 'http:' && !input.allowLoopbackHttp
      ? 'loopback HTTP requires the explicit connection setting'
      : null
  }
  if (classification === 'private') {
    if (input.confirmedOrigins.has(url.origin)) {
      return null
    }
    if (url.origin === input.firstOrigin && isLiteralAddress(url.hostname)) {
      return null
    }
    return 'a private address requires the origin the user entered or explicit confirmation'
  }
  return null
}

function bareHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '')
}

function isLiteralAddress(hostname: string): boolean {
  return isIP(bareHostname(hostname)) !== 0
}
