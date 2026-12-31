// Whether an IP address is on the public internet, for guards that keep a remote party from pointing
// Orca's requests into the user's own machine or network.
import { BlockList, isIP } from 'node:net'

// IANA special-purpose ranges (RFC 6890 and its updates) a public service never answers from.
const NOT_PUBLIC = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  NOT_PUBLIC.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::1', 128],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:2::', 48],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
] as const) {
  NOT_PUBLIC.addSubnet(network, prefix, 'ipv6')
}

type Groups = readonly number[]
const ipv4 = (high: number, low: number): string =>
  [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
const lastIpv4 = (groups: Groups): string[] => [ipv4(groups[6], groups[7])]

// IPv6 ranges whose packets go to an IPv4 address carried in the address, and where it sits.
const IPV4_CARRIERS = (
  [
    // IPv4-compatible (which holds :: and ::1), IPv4-mapped, SIIT and well-known NAT64.
    ['::', 96, lastIpv4],
    ['::ffff:0:0', 96, lastIpv4],
    ['::ffff:0:0:0', 96, lastIpv4],
    ['64:ff9b::', 96, lastIpv4],
    ['2002::', 16, (groups: Groups) => [ipv4(groups[1], groups[2])]],
    // Teredo: the server's IPv4, then the client's with every bit flipped.
    [
      '2001::',
      32,
      (groups: Groups) => [ipv4(groups[2], groups[3]), ipv4(groups[6] ^ 0xffff, groups[7] ^ 0xffff)]
    ]
  ] as const
).map(([network, prefix, carried]) => {
  const range = new BlockList()
  range.addSubnet(network, prefix, 'ipv6')
  return { range, carried }
})

/** Expects a valid IPv6 address without a zone; returns its eight 16-bit groups. */
function ipv6Groups(ipv6: string): number[] {
  const hex = ipv6.replace(
    /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
    (_match, a: string, b: string, c: string, d: string) =>
      `${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`
  )
  const [head, tail] = hex.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const gap = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0')
  return [...left, ...gap, ...right].map((group) => Number.parseInt(group, 16))
}

/** Extracts embedded IPv4 addresses from IPv6 translation/mapping ranges; excludes `::1` loopback. */
export function extractEmbeddedIpv4Addresses(address: string): string[] {
  const bare = address.split('%')[0]
  if (isIP(bare) !== 6) {
    return []
  }
  const groups = ipv6Groups(bare)
  // IPv6 loopback (::1) lives inside ::/96 but is loopback, not embedded 0.0.0.1.
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1
  ) {
    return []
  }
  const carrier = IPV4_CARRIERS.find(({ range }) => range.check(bare, 'ipv6'))
  return carrier ? carrier.carried(groups) : []
}

/** Whether `address` is a public IP address; anything that isn't an IP address is not. */
export function isPublicIpAddress(address: string): boolean {
  const bare = address.split('%')[0]
  const version = isIP(bare)
  if (version === 4) {
    return !NOT_PUBLIC.check(bare, 'ipv4')
  }
  if (version !== 6 || NOT_PUBLIC.check(bare, 'ipv6')) {
    return false
  }
  return extractEmbeddedIpv4Addresses(bare).every(isPublicIpAddress)
}
