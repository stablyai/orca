import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import type { PinnedEndpoint } from '../../../host/pinned-address-fetch'
import { isPublicIpAddress } from '../../../network/public-ip-address'

// Ranges refused even when private/loopback destinations are explicitly enabled
// (cloud metadata including AWS IMDSv2 IPv6 and Alibaba, link-local, unspecified, multicast).
const ALWAYS_BLOCKED = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['100.100.100.200', 32],
  ['169.254.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  ALWAYS_BLOCKED.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::', 128],
  ['fd00:ec2::254', 128],
  ['fe80::', 10],
  ['ff00::', 8]
] as const) {
  ALWAYS_BLOCKED.addSubnet(network, prefix, 'ipv6')
}

type Groups = readonly number[]
const ipv4FromWords = (high: number, low: number): string =>
  [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
const lastIpv4 = (groups: Groups): string[] => [ipv4FromWords(groups[6], groups[7])]

// IPv6 prefixes that embed an IPv4 address (NAT64, mapped, compatible, 6to4, Teredo).
const IPV4_CARRIERS = (
  [
    ['::', 96, lastIpv4],
    ['::ffff:0:0', 96, lastIpv4],
    ['::ffff:0:0:0', 96, lastIpv4],
    ['64:ff9b::', 96, lastIpv4],
    ['2002::', 16, (groups: Groups) => [ipv4FromWords(groups[1], groups[2])]],
    [
      '2001::',
      32,
      (groups: Groups) => [
        ipv4FromWords(groups[2], groups[3]),
        ipv4FromWords(groups[6] ^ 0xffff, groups[7] ^ 0xffff)
      ]
    ]
  ] as const
).map(([network, prefix, carried]) => {
  const range = new BlockList()
  range.addSubnet(network, prefix, 'ipv6')
  return { range, carried }
})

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

function isAlwaysBlockedIp(address: string): boolean {
  const bare = address.split('%')[0]
  const version = isIP(bare)
  if (version === 4) {
    return ALWAYS_BLOCKED.check(bare, 'ipv4')
  }
  if (version === 6) {
    if (ALWAYS_BLOCKED.check(bare, 'ipv6')) {
      return true
    }
    const carrier = IPV4_CARRIERS.find(({ range }) => range.check(bare, 'ipv6'))
    return Boolean(carrier && carrier.carried(ipv6Groups(bare)).some((v4) => isAlwaysBlockedIp(v4)))
  }
  return true
}

export type WebhookDestinationPolicy = {
  allowPrivateNetworks?: boolean
  allowedOrigins?: ReadonlySet<string>
  lookup?: (hostname: string) => Promise<readonly { address: string }[]>
}

export function readHostWebhookDestinationPolicy(): WebhookDestinationPolicy {
  const allowPrivateNetworks = process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_PRIVATE === '1'
  const rawOrigins = process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_ORIGINS?.trim()
  const allowedOrigins = rawOrigins
    ? new Set(
        rawOrigins
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      )
    : undefined
  return { allowPrivateNetworks, allowedOrigins }
}

export class WebhookDestinationError extends Error {
  constructor(
    readonly reason: string,
    message: string
  ) {
    super(message)
    this.name = 'WebhookDestinationError'
  }
}

export function maskWebhookUrl(raw: string): string {
  try {
    const parsed = new URL(raw)
    const hasPath = parsed.pathname && parsed.pathname !== '/'
    return `${parsed.origin}${hasPath ? '/…' : ''}`
  } catch {
    return '<invalid-url>'
  }
}

export function parseWebhookUrl(
  raw: string,
  policy: WebhookDestinationPolicy
): {
  url: URL
  host: string
  allowsPrivate: boolean
  explicitOriginAllowed: boolean
} {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new WebhookDestinationError('invalid_url', 'Invalid webhook URL')
  }
  if (url.username || url.password || raw.includes('#') || url.port === '0') {
    throw new WebhookDestinationError(
      'invalid_url',
      'Webhook URL must not contain credentials, fragments or port 0'
    )
  }
  const explicitOriginAllowed = policy.allowedOrigins?.has(url.origin) === true
  const allowsPrivate = policy.allowPrivateNetworks === true || explicitOriginAllowed
  if (url.protocol !== 'https:' && !(allowsPrivate && url.protocol === 'http:')) {
    throw new WebhookDestinationError(
      'insecure_scheme',
      'Webhook URL must use https: (http: requires explicit host-level private destination opt-in)'
    )
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host) {
    throw new WebhookDestinationError('invalid_url', 'Webhook URL is missing a host')
  }
  return { url, host, allowsPrivate, explicitOriginAllowed }
}

function assertAddressPermitted(
  address: string,
  url: URL,
  allowsPrivate: boolean,
  explicitOriginAllowed: boolean
): void {
  if (isAlwaysBlockedIp(address)) {
    throw new WebhookDestinationError(
      'blocked_destination',
      'Webhook destination resolves to a blocked link-local, metadata, unspecified or multicast address'
    )
  }
  const isPublic = isPublicIpAddress(address)
  if (!allowsPrivate && !isPublic) {
    throw new WebhookDestinationError(
      'non_public_destination',
      'Webhook destination must resolve to a public IP address unless private destinations are enabled on this Orca host'
    )
  }
  // Never allow plaintext HTTP to public internet addresses unless the exact origin was allowlisted.
  if (url.protocol === 'http:' && isPublic && !explicitOriginAllowed) {
    throw new WebhookDestinationError(
      'insecure_scheme',
      'Plaintext http: webhooks are restricted to private/loopback addresses or explicitly allowlisted origins'
    )
  }
}

/** Validates URL syntax, resolves DNS and verifies every returned IP so callers can dial pinned endpoints only. */
export async function resolveAndValidateWebhookTarget(
  raw: string,
  policy: WebhookDestinationPolicy
): Promise<{ url: URL; endpoints: PinnedEndpoint[] }> {
  const { url, host, allowsPrivate, explicitOriginAllowed } = parseWebhookUrl(raw, policy)
  if (isIP(host) !== 0) {
    assertAddressPermitted(host, url, allowsPrivate, explicitOriginAllowed)
    return { url, endpoints: [{ address: host }] }
  }
  const resolveHost =
    policy.lookup ??
    (async (hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }))
  let resolved: readonly { address: string }[]
  try {
    resolved = await resolveHost(host)
  } catch {
    throw new WebhookDestinationError('dns_failed', 'Could not resolve webhook destination host')
  }
  if (resolved.length === 0) {
    throw new WebhookDestinationError(
      'dns_failed',
      'Webhook destination host returned no addresses'
    )
  }
  for (const entry of resolved) {
    assertAddressPermitted(entry.address, url, allowsPrivate, explicitOriginAllowed)
  }
  return {
    url,
    endpoints: resolved.map((entry) => ({ address: entry.address }))
  }
}
