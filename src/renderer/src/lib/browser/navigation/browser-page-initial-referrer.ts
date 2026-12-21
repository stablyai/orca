import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../../shared/browser/navigation/browser-url'

const MAX_PENDING_REFERRERS = 128
const PENDING_REFERRER_TTL_MS = 5 * 60_000

type PendingInitialReferrer = {
  expectedModelUrl: string
  token: string
  expiresAt: number
}

const pending = new Map<string, PendingInitialReferrer>()

function normalizeModelUrl(rawUrl: string): string {
  const normalized = normalizeBrowserNavigationUrl(rawUrl.trim()) ?? rawUrl.trim()
  return redactKagiSessionToken(normalized)
}

function sweepExpired(now: number): void {
  for (const [pageId, entry] of pending) {
    if (entry.expiresAt <= now) {
      pending.delete(pageId)
    }
  }
}

export function queueBrowserPageInitialReferrer(
  pageId: string,
  rawUrl: string,
  token: string,
  now = Date.now()
): void {
  sweepExpired(now)
  pending.delete(pageId)
  pending.set(pageId, {
    expectedModelUrl: normalizeModelUrl(rawUrl),
    token,
    expiresAt: now + PENDING_REFERRER_TTL_MS
  })
  while (pending.size > MAX_PENDING_REFERRERS) {
    const oldest = pending.keys().next().value
    if (oldest === undefined) {
      break
    }
    pending.delete(oldest)
  }
}

export function prepareBrowserPageInitialReferrer(
  pageId: string,
  modelUrl: string | null,
  now = Date.now()
): { token: string; consume: () => void } | undefined {
  if (modelUrl === null) {
    pending.delete(pageId)
    return undefined
  }
  const entry = pending.get(pageId)
  if (!entry) {
    return undefined
  }
  if (entry.expiresAt <= now || entry.expectedModelUrl !== normalizeModelUrl(modelUrl)) {
    pending.delete(pageId)
    return undefined
  }
  return {
    token: entry.token,
    consume: () => {
      if (pending.get(pageId) === entry) {
        pending.delete(pageId)
      }
    }
  }
}

export function discardBrowserPageInitialReferrer(pageId: string): void {
  pending.delete(pageId)
}
