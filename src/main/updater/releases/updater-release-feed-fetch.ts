import { getMainHttpClient } from '../../network/http-client'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import {
  describeFetchDiagnostic,
  sanitizeUrlForDiagnostic
} from '../lifecycle/updater-check-diagnostic'
import { compareVersions, isValidVersion } from './updater-fallback'
import { raceWithAbort, type DatedReleaseTag } from './updater-release-delay'
import { FETCH_TIMEOUT_MS } from './updater-release-readiness'

const ATOM_FEED_URL = 'https://github.com/stablyai/orca/releases.atom'
const SAFE_ATOM_FEED_URL = sanitizeUrlForDiagnostic(ATOM_FEED_URL)
// Atom includes stable and prerelease tags without channel filtering.
const TAG_HREF_RE = /href="https:\/\/github\.com\/stablyai\/orca\/releases\/tag\/([^"]+)"/
const ENTRY_UPDATED_RE = /<updated>([^<]+)<\/updated>/
// Headers wait separately so slow TTFB survives; retries each get a fresh attempt budget (#13627).
const FEED_HEADER_TIMEOUT_MS = 15_000
const FEED_ATTEMPT_TIMEOUT_MS = 30_000
const FEED_MAX_ATTEMPTS = 3
const MAX_HEADER_BUFFER_CHARS = 65_536

export type FetchReleaseFeedOptions = {
  /** Return true once enough entries have been parsed to cancel the remainder of the stream. */
  shouldStop?: (tags: readonly DatedReleaseTag[]) => boolean
  /** Invoked with a concise sanitized diagnostic when all attempts fail. */
  onFailure?: (detail: string) => void
}

type FeedFetchResult = { tags: DatedReleaseTag[] | null; detail?: string }
let inFlightFeedFetch: Promise<FeedFetchResult> | null = null

function settleFeedResult(
  result: FeedFetchResult | null,
  signal: AbortSignal | undefined,
  onFailure: ((detail: string) => void) | undefined
): DatedReleaseTag[] | null {
  if (!signal?.aborted && result?.tags === null && result.detail) {
    onFailure?.(result.detail)
  }
  return result?.tags ?? null
}

export async function fetchReleaseFeedTags(
  signal?: AbortSignal,
  options?: FetchReleaseFeedOptions
): Promise<DatedReleaseTag[] | null> {
  if (signal?.aborted) {
    return null
  }
  const existing = inFlightFeedFetch
  if (existing) {
    return settleFeedResult(await raceWithAbort(existing, signal), signal, options?.onFailure)
  }
  if (options?.shouldStop) {
    return settleFeedResult(
      await loadReleaseFeedTags(signal, options.shouldStop),
      signal,
      options.onFailure
    )
  }
  const load = loadReleaseFeedTags(undefined, undefined)
  inFlightFeedFetch = load
  void load.finally(() => {
    if (inFlightFeedFetch === load) {
      inFlightFeedFetch = null
    }
  })
  return settleFeedResult(await raceWithAbort(load, signal), signal, options?.onFailure)
}

class ReleaseFeedFailure extends Error {
  constructor(
    readonly detail: string,
    readonly retryable = true
  ) {
    super(detail)
  }
}

async function loadReleaseFeedTags(
  signal?: AbortSignal,
  shouldStop?: (tags: readonly DatedReleaseTag[]) => boolean
): Promise<FeedFetchResult> {
  let lastFailureDetail: string | undefined
  for (let attempt = 1; attempt <= FEED_MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) {
      return { tags: null }
    }
    try {
      return { tags: await fetchReleaseFeedOnce(signal, shouldStop) }
    } catch (err) {
      if (signal?.aborted) {
        return { tags: null }
      }
      lastFailureDetail =
        err instanceof ReleaseFeedFailure ? err.detail : describeFetchDiagnostic(ATOM_FEED_URL, err)
      if (err instanceof ReleaseFeedFailure && !err.retryable) {
        return { tags: null, detail: lastFailureDetail }
      }
    }
    if (attempt < FEED_MAX_ATTEMPTS) {
      await raceWithAbort(new Promise<void>((r) => setTimeout(r, 500 * attempt)), signal)
    }
  }
  return { tags: null, detail: lastFailureDetail }
}

async function fetchReleaseFeedOnce(
  signal?: AbortSignal,
  shouldStop?: (tags: readonly DatedReleaseTag[]) => boolean
): Promise<DatedReleaseTag[]> {
  const controller = new AbortController()
  let abortReasonDetail: string | undefined
  let headerTimer: ReturnType<typeof setTimeout> | undefined
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  const abortWithDetail = (detail: string): void => {
    abortReasonDetail ??= detail
    controller.abort(new DOMException(detail, 'TimeoutError'))
  }
  const armStallTimer = (): void => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(
      () =>
        abortWithDetail(
          `Release feed stalled while downloading (${FETCH_TIMEOUT_MS / 1000}s idle, ${SAFE_ATOM_FEED_URL})`
        ),
      FETCH_TIMEOUT_MS
    )
  }
  const attemptTimer = setTimeout(
    () =>
      abortWithDetail(
        `Release feed timed out while downloading (${FEED_ATTEMPT_TIMEOUT_MS / 1000}s, ${SAFE_ATOM_FEED_URL})`
      ),
    FEED_ATTEMPT_TIMEOUT_MS
  )
  headerTimer = setTimeout(
    () =>
      abortWithDetail(
        `Release feed timed out waiting for headers (${FEED_HEADER_TIMEOUT_MS / 1000}s, ${SAFE_ATOM_FEED_URL})`
      ),
    FEED_HEADER_TIMEOUT_MS
  )
  const fetchSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  try {
    const res = await getMainHttpClient().fetch(ATOM_FEED_URL, { signal: fetchSignal })
    clearTimeout(headerTimer)
    headerTimer = undefined
    if (!res.ok) {
      res.body?.cancel().catch(() => {})
      throw new ReleaseFeedFailure(
        `Release feed returned HTTP ${res.status} (${SAFE_ATOM_FEED_URL})`,
        res.status >= 500
      )
    }
    const parser = createReleaseFeedStreamParser(shouldStop)
    if (!res.body) {
      parser.push(await res.text())
      return parser.finish()
    }
    const reader = res.body.getReader()
    for (;;) {
      armStallTimer()
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (parser.push(value)) {
        clearTimeout(stallTimer)
        stallTimer = undefined
        await reader.cancel().catch(() => {})
        break
      }
    }
    return parser.finish()
  } catch (err) {
    if (err instanceof ReleaseFeedFailure) {
      throw err
    }
    throw new ReleaseFeedFailure(
      abortReasonDetail ?? describeFetchDiagnostic(ATOM_FEED_URL, err),
      true
    )
  } finally {
    clearTimeout(headerTimer)
    clearTimeout(stallTimer)
    clearTimeout(attemptTimer)
  }
}

type ParserState = 'outside' | 'header' | 'skip-content' | 'skip-entry'

function createReleaseFeedStreamParser(shouldStop?: (tags: readonly DatedReleaseTag[]) => boolean) {
  const decoder = new TextDecoder('utf-8')
  const tags: DatedReleaseTag[] = []
  let state: ParserState = 'outside'
  let buffer = ''
  let currentTag: string | undefined
  let currentUpdated: number | null | undefined

  const emitCurrent = (): boolean => {
    const tag = currentTag
    const releasedAt = currentUpdated ?? null
    currentTag = undefined
    currentUpdated = undefined
    const version = tag ? normalizeTagToVersion(tag) : ''
    if (!tag || !isValidVersion(version)) {
      return false
    }
    tags.push({ tag, version, releasedAt })
    return shouldStop ? shouldStop(tags) : false
  }

  const scanHeader = (text: string): boolean => {
    currentTag ??= text.match(TAG_HREF_RE)?.[1]
    if (currentUpdated === undefined) {
      const updatedText = text.match(ENTRY_UPDATED_RE)?.[1]
      if (updatedText !== undefined) {
        const parsed = Date.parse(updatedText)
        currentUpdated = Number.isNaN(parsed) ? null : parsed
      }
    }
    return currentTag !== undefined && currentUpdated !== undefined
  }

  const processBuffer = (): boolean => {
    for (;;) {
      if (state === 'outside') {
        const entryIdx = buffer.indexOf('<entry')
        if (entryIdx === -1) {
          buffer = buffer.slice(-6)
          return false
        }
        const nextChar = buffer[entryIdx + 6]
        if (nextChar === undefined) {
          buffer = buffer.slice(entryIdx)
          return false
        }
        buffer = buffer.slice(entryIdx + 6)
        if (nextChar === '>' || /\s/.test(nextChar)) {
          state = 'header'
          currentTag = undefined
          currentUpdated = undefined
        }
        continue
      }
      const closeIdx = buffer.indexOf('</entry>')
      if (state === 'header') {
        const contentIdx = buffer.indexOf('<content')
        if (contentIdx !== -1 && (closeIdx === -1 || contentIdx < closeIdx)) {
          const complete = scanHeader(buffer.slice(0, contentIdx))
          buffer = buffer.slice(contentIdx + 8)
          if (complete && emitCurrent()) {
            return true
          }
          state = complete ? 'skip-entry' : 'skip-content'
          continue
        }
        if (closeIdx !== -1) {
          scanHeader(buffer.slice(0, closeIdx))
          buffer = buffer.slice(closeIdx + 8)
          state = 'outside'
          if (emitCurrent()) {
            return true
          }
          continue
        }
        if (scanHeader(buffer)) {
          buffer = buffer.slice(-7)
          state = 'skip-entry'
          if (emitCurrent()) {
            return true
          }
          continue
        }
        if (buffer.length > MAX_HEADER_BUFFER_CHARS) {
          buffer = buffer.slice(-7)
          state = 'skip-entry'
        }
        return false
      }
      if (state === 'skip-content') {
        const endContentIdx = buffer.indexOf('</content>')
        if (endContentIdx !== -1 && (closeIdx === -1 || endContentIdx < closeIdx)) {
          buffer = buffer.slice(endContentIdx + 10)
          state = 'header'
          continue
        }
      }
      if (closeIdx === -1) {
        buffer = buffer.slice(state === 'skip-content' ? -9 : -7)
        return false
      }
      buffer = buffer.slice(closeIdx + 8)
      const prevState = state
      state = 'outside'
      if (prevState === 'skip-content' && emitCurrent()) {
        return true
      }
    }
  }

  return {
    push(chunk: Uint8Array | string): boolean {
      buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
      return processBuffer()
    },
    finish(): DatedReleaseTag[] {
      const tail = decoder.decode()
      if (tail) {
        buffer += tail
        processBuffer()
      }
      tags.sort((left, right) => compareVersions(right.version, left.version))
      return tags
    }
  }
}
