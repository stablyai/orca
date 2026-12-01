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

const METADATA = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  '168.63.129.16',
  'fd00:ec2::254'
])

const NAT64 = new BlockList()
NAT64.addSubnet('64:ff9b::', 96, 'ipv6')
NAT64.addSubnet('64:ff9b:1::', 48, 'ipv6')

const SIX_TO_FOUR = new BlockList()
SIX_TO_FOUR.addSubnet('2002::', 16, 'ipv6')

const SITE_LOCAL = new BlockList()
SITE_LOCAL.addSubnet('fec0::', 10, 'ipv6')

/** Classifies a resolved address; hostnames are never classified as loopback by resolution. */
export function classifyMiotsuAddress(address: string): MiotsuAddressClass {
  const bare = address.replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  const version = isIP(bare)
  if (version === 0) {
    return 'invalid'
  }
  const normalized = bare.toLowerCase()
  const v4 = version === 6 ? mappedIpv4(normalized) : bare
  if (v4 !== null) {
    return classifyIpv4(v4)
  }
  if (METADATA.has(normalized)) {
    return 'metadata'
  }
  if (NAT64.check(normalized, 'ipv6')) {
    const embedded = embeddedIpv4(normalized)
    if (embedded !== null) {
      const classification = classifyIpv4(embedded)
      if (
        classification === 'metadata' ||
        classification === 'link-local' ||
        classification === 'loopback'
      ) {
        return classification
      }
    }
    return 'reserved'
  }
  if (SIX_TO_FOUR.check(normalized, 'ipv6') || SITE_LOCAL.check(normalized, 'ipv6')) {
    return 'reserved'
  }
  if (LOOPBACK.check(normalized, 'ipv6')) {
    return 'loopback'
  }
  if (LINK_LOCAL.check(normalized, 'ipv6')) {
    return 'link-local'
  }
  if (PRIVATE.check(normalized, 'ipv6')) {
    return 'private'
  }
  if (RESERVED.check(normalized, 'ipv6')) {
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

function embeddedIpv4(address: string): string | null {
  const groups = ipv6Groups(address)
  if (groups === null) {
    return null
  }
  return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.')
}

function ipv6Groups(address: string): number[] | null {
  const hex = address.replace(
    /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
    (_match, a: string, b: string, c: string, d: string) =>
      `${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`
  )
  const [head, tail] = hex.split('::')
  const left = head === '' ? [] : head.split(':')
  const right = tail === undefined || tail === '' ? [] : tail.split(':')
  if (tail === undefined && left.length !== 8) {
    return null
  }
  const gap = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0')
  const groups = [...left, ...gap, ...right].map((group) => Number.parseInt(group, 16))
  return groups.length === 8 && groups.every((group) => Number.isInteger(group)) ? groups : null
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
