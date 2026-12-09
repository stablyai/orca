import type { Cookie } from 'electron'
import type { CdpCookie } from './browser-cdp-cookie'
import { CookieSessionFatalError } from './browser-cookie-debugger-session'
import { normalizeCookieDomain } from './policy/cookie-domain-normalization'
import type {
  CookieClearIdentity,
  CookieClearPartitionKey,
  CookieImportWriteStore
} from './storage/cookie-store-contracts'
import {
  normalizeCookiePartitionSite,
  type SourcePartitionRead
} from './sources/browser-cookie-source-partition'

export type ImportedCookieFields = {
  url: string
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: Cookie['sameSite']
  expirationDate: number | undefined
}

export type ImportWritePlan =
  | { status: 'write'; identity: CookieClearIdentity }
  | { status: 'skip'; reason: string }

const HOST_PREFIX = '__Host-'

export function importedCookieIdentity(
  cookie: ImportedCookieFields,
  partitionKey: CookieClearPartitionKey | undefined
): CookieClearIdentity {
  // Source host-only cookies must omit domain in CDP to avoid widening their scope.
  const isHostPrefixed = cookie.name.startsWith(HOST_PREFIX)
  // Chromium rejects SameSite=None without Secure; downgrade legacy/Firefox unset rows to unspecified.
  const sameSite =
    cookie.sameSite === 'no_restriction' && !cookie.secure ? 'unspecified' : cookie.sameSite
  return {
    url: cookie.url,
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: isHostPrefixed || !cookie.domain.startsWith('.'),
    path: isHostPrefixed ? '/' : cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite,
    ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    ...(partitionKey ? { partitionKey } : {})
  }
}

export function planImportedCookieWrite(
  cookie: ImportedCookieFields,
  partition: SourcePartitionRead
): ImportWritePlan {
  if (partition.status === 'unreadable') {
    return { status: 'skip', reason: partition.reason }
  }
  return {
    status: 'write',
    identity: importedCookieIdentity(
      cookie,
      partition.status === 'partitioned' ? partition.partitionKey : undefined
    )
  }
}

export type SourceCookieToWrite = ImportedCookieFields & { partition: SourcePartitionRead }

export type ImportWritePhase = {
  importedCount: number
  writeRejected: number
  expired: number
  partitionSkipped: number
  domains: Set<string>
  failure: unknown
}

export function emptyImportWritePhase(): ImportWritePhase {
  return {
    importedCount: 0,
    writeRejected: 0,
    expired: 0,
    partitionSkipped: 0,
    domains: new Set<string>(),
    failure: null
  }
}

export type PlannableCookie = { domain: string; partition: SourcePartitionRead }

export type ImportWriteSkip<T extends PlannableCookie = SourceCookieToWrite> = {
  cookie: T
  reason: string
}

export type ImportWritePlanResult<T extends PlannableCookie = SourceCookieToWrite> = {
  writes: T[]
  skips: ImportWriteSkip<T>[]
}

export function planImportWrites<T extends PlannableCookie>(
  cookies: readonly T[]
): ImportWritePlanResult<T> {
  const writes: T[] = []
  const skips: ImportWriteSkip<T>[] = []
  for (const cookie of cookies) {
    if (cookie.partition.status === 'unreadable') {
      skips.push({ cookie, reason: cookie.partition.reason })
    } else {
      writes.push(cookie)
    }
  }
  return { writes, skips }
}

function summaryDomain(domain: string): string {
  return domain.startsWith('.') ? domain.slice(1) : domain
}

function firstNonPrintable(value: string): string {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code > 0x7e) {
      return `pos=${index} char=U+${code.toString(16).padStart(4, '0')}`
    }
  }
  return 'none found'
}

export function isExpiredImportRow(cookie: Pick<ImportedCookieFields, 'expirationDate'>): boolean {
  return cookie.expirationDate !== undefined && cookie.expirationDate <= Date.now() / 1_000
}

const COOKIE_BATCH_SIZE = 250

type CoordinateKeyCaches = {
  domains: Map<string, string | null>
  partitionSites: Map<string, string | null>
}

function isFatalCookieStoreError(err: unknown): boolean {
  if (err instanceof CookieSessionFatalError) {
    return true
  }
  const message = err instanceof Error ? err.message : String(err)
  return /debugger is not attached|target closed|webcontents.*destroyed/i.test(message)
}

function cookieCoordinateKey(
  identity: Pick<CookieClearIdentity, 'name' | 'domain' | 'path' | 'hostOnly' | 'partitionKey'>,
  caches: CoordinateKeyCaches
): string | null {
  const { domain } = identity
  if (!domain) {
    return null
  }
  let normalized = caches.domains.get(domain)
  if (normalized === undefined) {
    normalized = normalizeCookieDomain(domain)
    caches.domains.set(domain, normalized)
  }
  if (!normalized) {
    return null
  }
  const partition = identity.partitionKey
    ? `${identity.partitionKey.topLevelSite}|${identity.partitionKey.hasCrossSiteAncestor ? '1' : '0'}`
    : ''
  return `${identity.name}\0${normalized}\0${identity.path || '/'}\0${identity.hostOnly === true ? '1' : '0'}\0${partition}`
}

function cdpCookieCoordinateKey(cookie: CdpCookie, caches: CoordinateKeyCaches): string | null {
  if (cookie.partitionKeyOpaque === true) {
    return null
  }
  let partitionKey: CookieClearPartitionKey | undefined
  if (cookie.partitionKey) {
    const rawSite = cookie.partitionKey.topLevelSite ?? ''
    let topLevelSite = caches.partitionSites.get(rawSite)
    if (topLevelSite === undefined) {
      topLevelSite = normalizeCookiePartitionSite(rawSite)
      caches.partitionSites.set(rawSite, topLevelSite)
    }
    if (!topLevelSite || typeof cookie.partitionKey.hasCrossSiteAncestor !== 'boolean') {
      return null
    }
    partitionKey = {
      topLevelSite,
      hasCrossSiteAncestor: cookie.partitionKey.hasCrossSiteAncestor
    }
  }
  return cookieCoordinateKey(
    {
      name: cookie.name,
      domain: cookie.domain,
      path: cookie.path,
      hostOnly: !cookie.domain?.startsWith('.'),
      partitionKey
    },
    caches
  )
}

export async function writeImportedCookies(
  store: Pick<
    CookieImportWriteStore,
    'writeCookieIdentity' | 'writeCookieIdentities' | 'readAllCdpCookies'
  >,
  cookies: readonly SourceCookieToWrite[],
  options: { log: (message: string) => void }
): Promise<ImportWritePhase> {
  const phase = emptyImportWritePhase()
  const planned: { cookie: SourceCookieToWrite; identity: CookieClearIdentity }[] = []

  for (const cookie of cookies) {
    // Chromium treats an expired set as deletion of the destination coordinate.
    if (isExpiredImportRow(cookie)) {
      phase.expired += 1
      continue
    }
    const plan = planImportedCookieWrite(cookie, cookie.partition)
    if (plan.status === 'skip') {
      phase.partitionSkipped += 1
      options.log(
        `  cookie skipped, unreadable partition: domain=${summaryDomain(cookie.domain)} ${plan.reason}`
      )
      continue
    }
    planned.push({ cookie, identity: plan.identity })
  }

  const writeOneByOne = async (
    items: readonly { cookie: SourceCookieToWrite; identity: CookieClearIdentity }[]
  ): Promise<void> => {
    for (const { cookie, identity } of items) {
      if (isExpiredImportRow(cookie)) {
        phase.expired += 1
        continue
      }
      try {
        await store.writeCookieIdentity(identity)
        phase.importedCount += 1
        phase.domains.add(summaryDomain(cookie.domain))
      } catch (err) {
        // A dead debugger session invalidates all remaining writes; fail loud instead of truncating.
        if (isFatalCookieStoreError(err)) {
          throw err
        }
        phase.writeRejected += 1
        phase.failure = err
        if (phase.writeRejected <= 5) {
          options.log(
            `  cookie write REJECTED: domain=${summaryDomain(cookie.domain)} valLen=${cookie.value.length} badChar=${firstNonPrintable(cookie.value)} err=${String(err)}`
          )
        }
      }
    }
  }

  // Batch Network.setCookies returns {} even for store-level rejections, so require jar verification.
  if (!store.writeCookieIdentities || !store.readAllCdpCookies) {
    await writeOneByOne(planned)
    return phase
  }

  const batchSubmitted: { cookie: SourceCookieToWrite; identity: CookieClearIdentity }[] = []
  for (let offset = 0; offset < planned.length; offset += COOKIE_BATCH_SIZE) {
    const liveChunk: { cookie: SourceCookieToWrite; identity: CookieClearIdentity }[] = []
    for (const item of planned.slice(offset, offset + COOKIE_BATCH_SIZE)) {
      if (isExpiredImportRow(item.cookie)) {
        phase.expired += 1
      } else {
        liveChunk.push(item)
      }
    }
    if (liveChunk.length === 0) {
      continue
    }
    try {
      await store.writeCookieIdentities(liveChunk.map((item) => item.identity))
      batchSubmitted.push(...liveChunk)
    } catch (err) {
      if (isFatalCookieStoreError(err)) {
        throw err
      }
      // Fall back per cookie so one invalid row does not drop the rest of the batch.
      await writeOneByOne(liveChunk)
    }
  }

  if (batchSubmitted.length > 0) {
    const caches: CoordinateKeyCaches = { domains: new Map(), partitionSites: new Map() }
    const liveValues = new Map<string, string>()
    for (const live of await store.readAllCdpCookies()) {
      const key = cdpCookieCoordinateKey(live, caches)
      if (key) {
        liveValues.set(key, live.value)
      }
    }
    const lastExpectedValueByKey = new Map<string, string>()
    const submittedWithKey = batchSubmitted.map((item) => {
      const key = cookieCoordinateKey(item.identity, caches)
      if (key) {
        lastExpectedValueByKey.set(key, item.identity.value)
      }
      return { item, key }
    })
    const unconfirmed: { cookie: SourceCookieToWrite; identity: CookieClearIdentity }[] = []
    for (const { item, key } of submittedWithKey) {
      // Compare against the last submitted value for this coordinate so a stale jar value cannot confirm a dropped update.
      if (key && liveValues.get(key) === lastExpectedValueByKey.get(key)) {
        phase.importedCount += 1
        phase.domains.add(summaryDomain(item.cookie.domain))
      } else {
        unconfirmed.push(item)
      }
    }
    if (unconfirmed.length > 0) {
      await writeOneByOne(unconfirmed)
    }
  }

  return phase
}
