import { BlockList, isIP } from 'node:net'

export type MiotsuAddressClass =
  | 'public'
  | 'private'
  | 'loopback'
  | 'link-local'
  | 'metadata'
  | 'reserved'
  | 'invalid'

const LOOPBACK = new BlockList()
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK.addAddress('::1', 'ipv6')

const LINK_LOCAL = new BlockList()
LINK_LOCAL.addSubnet('169.254.0.0', 16, 'ipv4')
LINK_LOCAL.addSubnet('fe80::', 10, 'ipv6')

const PRIVATE = new BlockList()
for (const [network, prefix] of [
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16]
] as const) {
  PRIVATE.addSubnet(network, prefix, 'ipv4')
}
PRIVATE.addSubnet('fc00::', 7, 'ipv6')

const RESERVED = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  RESERVED.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::', 128],
  ['2001:db8::', 32],
  ['ff00::', 8]
] as const) {
  RESERVED.addSubnet(network, prefix, 'ipv6')
}

const METADATA = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200', 'fd00:ec2::254'])

/** Classifies a resolved address; hostnames are never classified as loopback by resolution. */
export function classifyMiotsuAddress(address: string): MiotsuAddressClass {
  const bare = address.replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const version = isIP(bare)
  if (version === 0) {
    return 'invalid'
  }
  const v4 = version === 6 ? mappedIpv4(bare.toLowerCase()) : bare
  if (v4 !== null) {
    return classifyIpv4(v4)
  }
  if (METADATA.has(bare.toLowerCase())) {
    return 'metadata'
  }
  if (LOOPBACK.check(bare, 'ipv6')) {
    return 'loopback'
  }
  if (LINK_LOCAL.check(bare, 'ipv6')) {
    return 'link-local'
  }
  if (PRIVATE.check(bare, 'ipv6')) {
    return 'private'
  }
  if (RESERVED.check(bare, 'ipv6')) {
    return 'reserved'
  }
  return 'public'
}

function classifyIpv4(address: string): MiotsuAddressClass {
  if (METADATA.has(address)) {
    return 'metadata'
  }
  if (LOOPBACK.check(address, 'ipv4')) {
    return 'loopback'
  }
  if (LINK_LOCAL.check(address, 'ipv4')) {
    return 'link-local'
  }
  if (PRIVATE.check(address, 'ipv4')) {
    return 'private'
  }
  if (RESERVED.check(address, 'ipv4')) {
    return 'reserved'
  }
  return 'public'
}

function mappedIpv4(address: string): string | null {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)
  if (dotted !== null) {
    return dotted[1]!
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address)
  if (hex === null) {
    return null
  }
  const high = Number.parseInt(hex[1]!, 16)
  const low = Number.parseInt(hex[2]!, 16)
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
}
