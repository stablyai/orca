import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import type { PinnedEndpoint } from '../../../host/pinned-address-fetch'
import { extractEmbeddedIpv4Addresses, isPublicIpAddress } from '../../../network/public-ip-address'

const MAX_CONCURRENT_DNS_LOOKUPS = 16
const DEFAULT_DNS_TIMEOUT_MS = 10_000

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

let activeDnsLookups = 0
const dnsSlotWaiters: {
  grant: () => void
  cancel: (reason: WebhookDestinationError) => void
}[] = []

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
    return extractEmbeddedIpv4Addresses(bare).some((v4) => isAlwaysBlockedIp(v4))
  }
  return true
}

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

export type WebhookDestinationPolicy = {
  allowPrivateNetworks?: boolean
  allowedOrigins?: ReadonlySet<string>
  lookup?: (hostname: string) => Promise<readonly { address: string }[]>
  dnsTimeoutMs?: number
}

export function readHostWebhookDestinationPolicy(): WebhookDestinationPolicy {
  const allowPrivateNetworks = process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_PRIVATE === '1'
  const rawOrigins = process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_ORIGINS?.trim()
  let allowedOrigins: Set<string> | undefined
  if (rawOrigins) {
    allowedOrigins = new Set<string>()
    for (const item of rawOrigins.split(',')) {
      const trimmed = item.trim()
      if (!trimmed) {
        continue
      }
      const normalized = normalizeOrigin(trimmed)
      if (normalized) {
        allowedOrigins.add(normalized)
      } else {
        console.warn(`[outbound-webhooks] Ignoring invalid allowlisted origin entry: ${trimmed}`)
      }
    }
  }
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
  let explicitOriginAllowed = false
  if (policy.allowedOrigins) {
    if (policy.allowedOrigins.has(url.origin)) {
      explicitOriginAllowed = true
    } else {
      for (const candidate of policy.allowedOrigins) {
        if (normalizeOrigin(candidate) === url.origin) {
          explicitOriginAllowed = true
          break
        }
      }
    }
  }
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

async function acquireDnsSlot(signal?: AbortSignal, timeoutMs?: number): Promise<void> {
  if (signal?.aborted) {
    throw new WebhookDestinationError('aborted', 'Webhook destination resolution aborted')
  }
  if (activeDnsLookups < MAX_CONCURRENT_DNS_LOOKUPS) {
    activeDnsLookups += 1
    return
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer)
      }
      signal?.removeEventListener('abort', onAbort)
    }
    const waiter = {
      grant: () => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        activeDnsLookups += 1
        resolve()
      },
      cancel: (reason: WebhookDestinationError) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        reject(reason)
      }
    }
    const removeWaiter = (): void => {
      const idx = dnsSlotWaiters.indexOf(waiter)
      if (idx !== -1) {
        dnsSlotWaiters.splice(idx, 1)
      }
    }
    const onAbort = (): void => {
      removeWaiter()
      waiter.cancel(
        new WebhookDestinationError('aborted', 'Webhook destination resolution aborted')
      )
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer =
      timeoutMs !== undefined && timeoutMs > 0
        ? setTimeout(() => {
            removeWaiter()
            waiter.cancel(
              new WebhookDestinationError('timeout', 'Webhook destination resolution timed out')
            )
          }, timeoutMs)
        : null
    timer?.unref?.()
    dnsSlotWaiters.push(waiter)
  })
}

function releaseDnsSlot(): void {
  activeDnsLookups = Math.max(0, activeDnsLookups - 1)
  const next = dnsSlotWaiters.shift()
  if (next) {
    next.grant()
  }
}

async function runBoundedLookup(
  resolveHost: (hostname: string) => Promise<readonly { address: string }[]>,
  host: string,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_DNS_TIMEOUT_MS
): Promise<readonly { address: string }[]> {
  await acquireDnsSlot(signal, timeoutMs)
  let released = false
  const releaseOnce = (): void => {
    if (!released) {
      released = true
      releaseDnsSlot()
    }
  }
  const lookupPromise = Promise.resolve()
    .then(() => resolveHost(host))
    .finally(releaseOnce)
  // Swallow late rejections if caller timed out or aborted before the OS lookup settled.
  lookupPromise.catch(() => {})

  return await new Promise<readonly { address: string }[]>((resolve, reject) => {
    let settled = false
    const done = (fn: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => {
      done(() =>
        reject(new WebhookDestinationError('aborted', 'Webhook destination resolution aborted'))
      )
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            done(() =>
              reject(
                new WebhookDestinationError('timeout', 'Webhook destination resolution timed out')
              )
            )
          }, timeoutMs)
        : null
    timer?.unref?.()
    lookupPromise.then(
      (result) => done(() => resolve(result)),
      () =>
        done(() =>
          reject(
            new WebhookDestinationError('dns_failed', 'Could not resolve webhook destination host')
          )
        )
    )
  })
}

/** Validates URL syntax, resolves DNS within bounded concurrency/deadline and verifies every returned IP so callers dial pinned endpoints only. */
export async function resolveAndValidateWebhookTarget(
  raw: string,
  policy: WebhookDestinationPolicy,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<{ url: URL; endpoints: PinnedEndpoint[] }> {
  const { url, host, allowsPrivate, explicitOriginAllowed } = parseWebhookUrl(raw, policy)
  if (isIP(host) !== 0) {
    assertAddressPermitted(host, url, allowsPrivate, explicitOriginAllowed)
    return { url, endpoints: [{ address: host }] }
  }
  const resolveHost =
    policy.lookup ??
    (async (hostname: string) => dnsLookup(hostname, { all: true, verbatim: true }))
  const resolved = await runBoundedLookup(
    resolveHost,
    host,
    options.signal,
    options.timeoutMs ?? policy.dnsTimeoutMs ?? DEFAULT_DNS_TIMEOUT_MS
  )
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
