import { createHash } from 'node:crypto'
import type { ArtifactListItem } from '../../shared/artifacts/artifacts'

/** A host may list artifacts it keeps outside Orca (a bucket, a static site) from this JSON index. */
export const ARTIFACT_INDEX_URL_ENV = 'ORCA_ARTIFACTS_INDEX_URL'

const INDEX_TIMEOUT_MS = 10_000
const INDEX_MAX_CHARS = 4 * 1024 * 1024
const PROBE_TIMEOUT_MS = 4_000
// Why: a huge index must not turn one panel refresh into thousands of HEAD requests.
const PROBE_MAX_ENTRIES = 200
const EPOCH_ISO = new Date(0).toISOString()

type ExternalArtifactEntry = {
  url: string
  title?: string
  publishedAt?: string
  expiresAt?: string
  sizeBytes?: number
  contentType?: 'text/markdown'
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

function fileNameOf(url: string): string {
  try {
    const name = new URL(url).pathname.split('/').pop()
    return name ? decodeURIComponent(name) : 'artifact'
  } catch {
    return 'artifact'
  }
}

/** Entries the host may read: an absolute http(s) URL each, deduplicated. Anything else is skipped. */
export function parseExternalArtifactIndex(text: string): ExternalArtifactEntry[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const rawEntries =
    parsed && typeof parsed === 'object' && 'artifacts' in parsed
      ? (parsed as { artifacts?: unknown }).artifacts
      : parsed
  if (!Array.isArray(rawEntries)) {
    return []
  }
  const seen = new Set<string>()
  const entries: ExternalArtifactEntry[] = []
  for (const raw of rawEntries) {
    if (!raw || typeof raw !== 'object') {
      continue
    }
    const record = raw as Record<string, unknown>
    const url = httpUrl(record.url)
    if (!url || seen.has(url)) {
      continue
    }
    seen.add(url)
    const publishedAt = isoDate(record.publishedAt)
    const expiresAt = isoDate(record.expiresAt)
    const sizeBytes = record.sizeBytes
    entries.push({
      url,
      ...(typeof record.title === 'string' && record.title.trim()
        ? { title: record.title.trim().slice(0, 512) }
        : {}),
      ...(publishedAt ? { publishedAt } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes >= 0
        ? { sizeBytes }
        : {}),
      ...(record.contentType === 'text/markdown' ? { contentType: 'text/markdown' as const } : {})
    })
  }
  return entries
}

/** A HEAD that is explicitly gone marks the entry expired; a network failure leaves it as it was. */
async function artifactIsGone(url: string, fetchImpl: typeof fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    return response.status === 403 || response.status === 404 || response.status === 410
  } catch {
    return false
  }
}

function toListItem(entry: ExternalArtifactEntry, gone: boolean, now: number): ArtifactListItem {
  const updatedAt = entry.publishedAt ?? new Date(now).toISOString()
  const expiredByTime = entry.expiresAt !== undefined && Date.parse(entry.expiresAt) <= now
  // Why: a gone object reads as expired, so a listed row never opens a silent 404.
  const expiresAt = expiredByTime
    ? entry.expiresAt!
    : gone
      ? new Date(now - 1_000).toISOString()
      : (entry.expiresAt ?? '')
  return {
    artifact: {
      version: 1,
      slug: `external-${createHash('sha256').update(entry.url).digest('hex').slice(0, 32)}`,
      title: entry.title ?? null,
      originalFileName: fileNameOf(entry.url),
      sourceContentType: entry.contentType ?? 'text/html',
      renderedContentType: 'text/html',
      createdAt: entry.publishedAt ?? EPOCH_ISO,
      updatedAt,
      expiresAt,
      byteSize: entry.sizeBytes ?? 0,
      deletedAt: null,
      source: 'external'
    },
    shareUrl: entry.url
  }
}

/** Read and map the host's external index. It only ever GETs the index and HEADs the entries. */
export async function readExternalArtifactIndex(
  indexUrl: string | undefined,
  options: { now?: number; fetchImpl?: typeof fetch } = {}
): Promise<ArtifactListItem[]> {
  const url = httpUrl(indexUrl)
  if (!url) {
    return []
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now()
  let text: string
  try {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(INDEX_TIMEOUT_MS)
    })
    if (!response.ok) {
      return []
    }
    text = await response.text()
  } catch {
    return []
  }
  if (text.length > INDEX_MAX_CHARS) {
    return []
  }
  const entries = parseExternalArtifactIndex(text)
  const gone =
    entries.length <= PROBE_MAX_ENTRIES
      ? await Promise.all(entries.map((entry) => artifactIsGone(entry.url, fetchImpl)))
      : entries.map(() => false)
  return entries.map((entry, index) => toListItem(entry, gone[index], now))
}
