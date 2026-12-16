import { lookup, type LookupAddress } from 'node:dns'
import { isIP, type LookupFunction } from 'node:net'
import { isPublicIpAddress } from '../network/public-ip-address'

const BLOCKED_NAME_SUFFIXES = ['.localhost', '.internal', '.local']

export const isBlockedAddress = (address: string): boolean => !isPublicIpAddress(address)

/** URL hostnames keep IPv6 brackets and trailing root dots; both are stripped before checking. */
export function isBlockedHost(hostname: string): boolean {
  const unbracketed = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  let end = unbracketed.length
  while (end > 0 && unbracketed.charCodeAt(end - 1) === 46) {
    end -= 1
  }
  const host = end === unbracketed.length ? unbracketed : unbracketed.slice(0, end)
  if (!host || host === 'localhost' || BLOCKED_NAME_SUFFIXES.some((s) => host.endsWith(s))) {
    return true
  }
  return isIP(host.split('%')[0]) !== 0 && isBlockedAddress(host)
}

/** An http(s) URL without credentials whose host is not an internal name or address. */
export function linkPreviewTarget(raw: string, base?: URL): URL | null {
  let url: URL
  try {
    url = new URL(raw, base)
  } catch {
    return null
  }
  const http = url.protocol === 'http:' || url.protocol === 'https:'
  return http && !url.username && !url.password && !isBlockedHost(url.hostname) ? url : null
}

/** Refuses the connection when any resolved address is internal, so DNS rebinding cannot pick one. */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) {
      callback(error, '')
      return
    }
    if (
      isBlockedHost(hostname) ||
      addresses.length === 0 ||
      addresses.some(({ address }) => isBlockedAddress(address))
    ) {
      callback(
        Object.assign(new Error(`Link preview refused internal host ${hostname}`), {
          code: 'ERR_LINK_PREVIEW_BLOCKED_ADDRESS'
        }),
        ''
      )
      return
    }
    if (options.all) {
      callback(null, addresses)
    } else {
      callback(null, addresses[0].address, addresses[0].family)
    }
  })
}
