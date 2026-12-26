import { publishDocPreviewFailure } from './doc-preview-failure-notice'
import { getDocPreviewGrant } from './doc-preview-grant-registry'
import { readDocPreviewGuestBoundGrantId } from './doc-preview-guest-policy'

const OUTSIDE_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])
// A document chooses its hosts; bound what reaches app chrome.
const MAX_NOTICED_HOSTS = 20
const MAX_COUNTED_HOSTS = 1_000
// DNS names stop at 253 characters; the port adds at most six.
const MAX_HOST_LENGTH = 259
// Throttle repeated refusals so a document cannot flood the preview notice UI.
const NOTICE_MIN_INTERVAL_MS = 1_000

type BlockedTally = {
  count: number
  hosts: Set<string>
  publishedAt: number
  pending: ReturnType<typeof setTimeout> | null
}

// One tally per committed document, matching the shell clearing its notice on commit.
const talliesByGuest = new WeakMap<Electron.WebContents, BlockedTally>()

function readOutsideHost(blockedUrl: unknown): string | null {
  if (typeof blockedUrl !== 'string') {
    return null
  }
  try {
    const { protocol, host } = new URL(blockedUrl)
    return OUTSIDE_PROTOCOLS.has(protocol) && host && host.length <= MAX_HOST_LENGTH ? host : null
  } catch {
    return null
  }
}

function emptyTally(): BlockedTally {
  return { count: 0, hosts: new Set(), publishedAt: Number.NEGATIVE_INFINITY, pending: null }
}

function tallyFor(guest: Electron.WebContents): BlockedTally {
  const existing = talliesByGuest.get(guest)
  if (existing) {
    return existing
  }
  const created = emptyTally()
  talliesByGuest.set(guest, created)
  const reset = (): void => {
    const tally = talliesByGuest.get(guest)
    if (tally?.pending) {
      clearTimeout(tally.pending)
    }
    talliesByGuest.set(guest, emptyTally())
  }
  guest.on('did-navigate', reset)
  guest.once('destroyed', reset)
  return created
}

function publishTally(guest: Electron.WebContents, tally: BlockedTally): void {
  tally.pending = null
  tally.publishedAt = Date.now()
  const grantId = readDocPreviewGuestBoundGrantId(guest)
  if (grantId === null || !getDocPreviewGrant(grantId)) {
    return
  }
  publishDocPreviewFailure({
    grantId,
    reason: 'network-blocked',
    count: tally.count,
    hosts: [...tally.hosts].slice(0, MAX_NOTICED_HOSTS),
    hostCount: tally.hosts.size
  })
}

/** Count an outside request the preview's CSP refused and tell the shell, throttled. */
export function noticeDocPreviewNetworkBlocked(
  guest: Electron.WebContents,
  blockedUrl: unknown
): void {
  const grantId = readDocPreviewGuestBoundGrantId(guest)
  const host = readOutsideHost(blockedUrl)
  if (grantId === null || host === null || !getDocPreviewGrant(grantId)) {
    return
  }
  const tally = tallyFor(guest)
  tally.count += 1
  if (tally.hosts.size < MAX_COUNTED_HOSTS) {
    tally.hosts.add(host)
  }
  if (tally.pending) {
    return
  }
  const wait = tally.publishedAt + NOTICE_MIN_INTERVAL_MS - Date.now()
  if (wait <= 0) {
    publishTally(guest, tally)
    return
  }
  tally.pending = setTimeout(() => publishTally(guest, tally), wait)
  tally.pending.unref?.()
}
