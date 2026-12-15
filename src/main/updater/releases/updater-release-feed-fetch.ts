import { getMainHttpClient } from '../../network/http-client'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { compareVersions, isValidVersion } from './updater-fallback'
import { raceWithAbort, type DatedReleaseTag } from './updater-release-delay'
import { FETCH_TIMEOUT_MS } from './updater-release-readiness'

const ATOM_FEED_URL = 'https://github.com/brandonhsz/Topoductor/releases.atom'
// Atom includes stable and prerelease tags without channel filtering.
const ENTRY_RE = /<entry>([\s\S]*?)<\/entry>/g
const TAG_HREF_RE = /href="https:\/\/github\.com\/brandonhsz\/Topoductor\/releases\/tag\/([^"]+)"/
const ENTRY_UPDATED_RE = /<updated>([^<]+)<\/updated>/
// Why: the feed is ~3 MB uncompressed and GitHub can take seconds to render it, so a total 5 s
// deadline failed slow links mid-body (#55015). Only a body stall fails fast; retries and the
// slow first byte all share the cap, which bounds the update check.
const FEED_TOTAL_TIMEOUT_MS = 15_000
const FEED_MAX_ATTEMPTS = 3
let inFlightFeedFetch: Promise<DatedReleaseTag[] | null> | null = null

export async function fetchReleaseFeedTags(
  signal?: AbortSignal
): Promise<DatedReleaseTag[] | null> {
  if (signal?.aborted) {
    return null
  }
  const existing = inFlightFeedFetch
  if (existing) {
    return raceWithAbort(existing, signal)
  }
  const load = loadReleaseFeedTags()
  inFlightFeedFetch = load
  void load.finally(() => {
    if (inFlightFeedFetch === load) {
      inFlightFeedFetch = null
    }
  })
  return raceWithAbort(load, signal)
}

async function loadReleaseFeedTags(): Promise<DatedReleaseTag[] | null> {
  const deadline = AbortSignal.timeout(FEED_TOTAL_TIMEOUT_MS)
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchReleaseFeedOnce(deadline)
    } catch {
      // Stalls, resets, TLS errors and 5xx retry below while the shared deadline allows.
    }
    if (attempt === FEED_MAX_ATTEMPTS || deadline.aborted) {
      return null
    }
    const backoff = new Promise<void>((resolve) => setTimeout(resolve, 500 * attempt))
    await raceWithAbort(backoff, deadline)
  }
}

async function fetchReleaseFeedOnce(deadline: AbortSignal): Promise<DatedReleaseTag[] | null> {
  const stalled = new AbortController()
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  const armStallTimer = (): void => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(() => stalled.abort(), FETCH_TIMEOUT_MS)
  }
  try {
    // Headers wait on the total deadline only; the stall timer starts with the body.
    const res = await getMainHttpClient().fetch(ATOM_FEED_URL, {
      signal: AbortSignal.any([stalled.signal, deadline])
    })
    if (!res.ok || !res.body) {
      res.body?.cancel().catch(() => {})
      // GitHub 5xx is transient and retries below; a 4xx will not change on retry.
      if (res.status >= 500) {
        throw new Error(`Release feed HTTP ${res.status}`)
      }
      return null
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    for (;;) {
      armStallTimer()
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      chunks.push(value)
    }
    return parseReleaseFeed(Buffer.concat(chunks).toString('utf8'))
  } finally {
    clearTimeout(stallTimer)
  }
}

function parseReleaseFeed(body: string): DatedReleaseTag[] {
  const tags: DatedReleaseTag[] = []
  for (const entry of body.matchAll(ENTRY_RE)) {
    const tag = entry[1].match(TAG_HREF_RE)?.[1]
    if (!tag) {
      continue
    }
    const version = normalizeTagToVersion(tag)
    if (isValidVersion(version)) {
      const releasedAt = Date.parse(entry[1].match(ENTRY_UPDATED_RE)?.[1] ?? '')
      tags.push({ tag, version, releasedAt: Number.isNaN(releasedAt) ? null : releasedAt })
    }
  }
  tags.sort((left, right) => compareVersions(right.version, left.version))
  return tags
}
