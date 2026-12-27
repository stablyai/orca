import { randomUUID } from 'node:crypto'
import { redactKagiSessionToken } from '../../../shared/browser/navigation/browser-url'

const MAX_PENDING_REFERRERS = 128
const PENDING_REFERRER_TTL_MS = 5 * 60_000

type PendingReferrer = {
  rendererId: number
  expectedUrl: string
  referrer: Electron.Referrer
  expiresAt: number
  reserved?: boolean
}

const pending = new Map<string, PendingReferrer>()

function sweepExpired(now: number): void {
  for (const [token, entry] of pending) {
    if (entry.expiresAt <= now) {
      pending.delete(token)
    }
  }
}

export function resolveBrowserPopupHttpReferrer(
  referrer: Electron.Referrer | undefined,
  suppressReferrer = false
): Electron.Referrer | undefined {
  if (suppressReferrer || !referrer?.url || referrer.policy === 'no-referrer') {
    return undefined
  }
  try {
    const parsed = new URL(referrer.url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined
    }
  } catch {
    return undefined
  }
  return { url: referrer.url, policy: referrer.policy }
}

export function mintBrowserPageInitialReferrer(
  rendererId: number,
  targetUrl: string,
  referrer: Electron.Referrer,
  now = Date.now()
): string {
  sweepExpired(now)
  const token = randomUUID()
  pending.set(token, {
    rendererId,
    expectedUrl: redactKagiSessionToken(targetUrl),
    referrer: { url: referrer.url, policy: referrer.policy },
    expiresAt: now + PENDING_REFERRER_TTL_MS
  })
  while (pending.size > MAX_PENDING_REFERRERS) {
    const oldest = pending.keys().next().value
    if (oldest === undefined) {
      break
    }
    pending.delete(oldest)
  }
  return token
}

const NOOP_LEASE = { consume: () => {}, release: () => {} }

/** Reserves a single-use referrer token for one in-flight preparePageAttach; release on cookie-restore retry, consume on completion or error. */
export function resolveBrowserPageAttachReferrer(
  token: unknown,
  rendererId: number,
  targetUrl: string,
  explicitlyRequested: boolean,
  now = Date.now()
): { httpReferrer?: Electron.Referrer; consume: () => void; release: () => void } {
  if (typeof token !== 'string' || !token) {
    return NOOP_LEASE
  }
  const entry = pending.get(token)
  if (!entry) {
    return NOOP_LEASE
  }
  if (entry.expiresAt <= now) {
    pending.delete(token)
    return NOOP_LEASE
  }
  if (entry.rendererId !== rendererId) {
    return NOOP_LEASE
  }
  if (explicitlyRequested) {
    pending.delete(token)
    return NOOP_LEASE
  }
  if (entry.reserved || entry.expectedUrl !== redactKagiSessionToken(targetUrl)) {
    return NOOP_LEASE
  }
  entry.reserved = true
  return {
    httpReferrer: entry.referrer,
    consume: () => {
      if (pending.get(token) === entry) {
        pending.delete(token)
      }
    },
    release: () => {
      if (pending.get(token) === entry) {
        entry.reserved = false
      }
    }
  }
}

export function clearBrowserPageInitialReferrersForRenderer(rendererId: number): void {
  for (const [token, entry] of pending) {
    if (entry.rendererId === rendererId) {
      pending.delete(token)
    }
  }
}
