import { createHash } from 'node:crypto'
import type { RepoIcon } from '../../../../shared/repository/appearance/repo-icon'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  MAX_REPO_ICON_DATA_URL_BYTES,
  projectGroupIconFeedKey,
  repoIconFeedKey,
  type RepoIconDataUrlsReply
} from '../../../../shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import {
  fetchRemoteRepoIcon,
  type FetchedRepoIcon,
  type RepoIconFetch
} from './repo-icon-remote-fetch'
import { iconDataUrl, type IconPngEncoder } from './icon-data-url'

// Remote bytes are untrusted; user-picked local icons already display on desktop and need only a decode-bomb cap.
const MAX_REMOTE_DECODE_EDGE_PX = 512
const MAX_LOCAL_DECODE_EDGE_PX = 2048
const ENCODED_EDGES_PX = [64, 32] as const
const SUCCESS_TTL_MS = 60 * 60 * 1000
const FAILURE_TTL_MS = 5 * 60 * 1000
const MAX_CACHE_BYTES = 1024 * 1024
const CACHE_ENTRY_OVERHEAD_BYTES = 128
// Four concurrent fetches keep a slow 16-id read within 20s, under the phone's 30s timeout.
const MAX_CONCURRENT_FETCHES = 4

type ImageRepoIcon = Extract<RepoIcon, { type: 'image' }>
type CacheEntry = { dataUrl: string | null; expiresAt: number }

/** Content-addressed, so repos sharing an avatar share one id and a changed icon gets a new one. */
export function repoIconId(icon: RepoIcon | null | undefined): string | null {
  if (icon?.type !== 'image') {
    return null
  }
  return createHash('sha256').update(`${icon.source}\n${icon.src}`).digest('base64url').slice(0, 22)
}

function decodeDataUrl(src: string): FetchedRepoIcon | null {
  const match = /^data:([^;,]+);base64,([\s\S]*)$/i.exec(src)
  return match ? { mimeType: match[1].toLowerCase(), bytes: Buffer.from(match[2], 'base64') } : null
}

/**
 * The workspace icons the window shows (each repo's and project group's), as small data URLs a phone can
 * draw even where its shell admits no https images. Without an encoder (orcad) small images pass
 * through unchanged and larger ones fall back.
 */
export class RepoIconDataUrls {
  private readonly cache = new Map<string, CacheEntry & { bytes: number }>()
  private readonly inFlight = new Map<string, Promise<string | null>>()
  private idsBySrc = new Map<string, { source: string; id: string }>()
  private cacheBytes = 0
  private activeFetches = 0
  private readonly fetchQueue: (() => void)[] = []

  constructor(
    private readonly options: {
      repos: () => readonly Repo[]
      projectGroups: () => readonly ProjectGroup[]
      fetch: RepoIconFetch
      encoder: () => IconPngEncoder | undefined
      now?: () => number
      fetchTimeoutMs?: number
    }
  ) {}

  async read(ids: readonly string[]): Promise<RepoIconDataUrlsReply> {
    const icons = this.currentIcons()
    const dataUrls = await Promise.all(ids.map((id) => this.dataUrlFor(id, icons.get(id))))
    return { icons: ids.map((id, index) => ({ id, dataUrl: dataUrls[index] })) }
  }

  /** Each repo's and project group's icon id by feed key, which the feed publishes; those without an image are absent. */
  idsByRepo(): Record<string, string> {
    return Object.fromEntries(this.identifiedIcons().map(({ key, id }) => [key, id]))
  }

  private currentIcons(): Map<string, ImageRepoIcon> {
    return new Map(this.identifiedIcons().map(({ icon, id }) => [id, icon]))
  }

  private ownedIcons(): { key: string; icon: RepoIcon | null | undefined }[] {
    return [
      ...this.options.repos().map((repo) => ({ key: repoIconFeedKey(repo), icon: repo.repoIcon })),
      ...this.options
        .projectGroups()
        .map((group) => ({ key: projectGroupIconFeedKey(group), icon: group.icon }))
    ]
  }

  private identifiedIcons(): { key: string; icon: ImageRepoIcon; id: string }[] {
    const identified: { key: string; icon: ImageRepoIcon; id: string }[] = []
    const idsBySrc = new Map<string, { source: string; id: string }>()
    for (const { key, icon } of this.ownedIcons()) {
      if (icon?.type !== 'image') {
        continue
      }
      // Why keyed by the src itself: an upload's src is up to 400 KB, and hydration keeps handing
      // back the same string, so its hash is cached on it instead of re-hashing every read.
      const known = this.idsBySrc.get(icon.src)
      const id = known?.source === icon.source ? known.id : repoIconId(icon)
      if (id) {
        idsBySrc.set(icon.src, { source: icon.source, id })
        identified.push({ key, icon, id })
      }
    }
    this.idsBySrc = idsBySrc
    return identified
  }

  private dataUrlFor(id: string, icon: ImageRepoIcon | undefined): Promise<string | null> {
    if (!icon) {
      return Promise.resolve(null)
    }
    const now = this.now()
    const cached = this.cache.get(id)
    if (cached && cached.expiresAt > now) {
      this.cache.delete(id)
      this.cache.set(id, cached)
      return Promise.resolve(cached.dataUrl)
    }
    const pending = this.inFlight.get(id)
    if (pending) {
      return pending
    }
    const produced = this.produce(icon)
      .catch(() => null)
      .then((dataUrl) => {
        this.inFlight.delete(id)
        this.remember(id, dataUrl)
        return dataUrl
      })
    this.inFlight.set(id, produced)
    return produced
  }

  private async produce(icon: ImageRepoIcon): Promise<string | null> {
    const remote = icon.src.startsWith('https:')
    const image = remote ? await this.fetchLimited(icon.src) : decodeDataUrl(icon.src)
    if (!image) {
      return null
    }
    return iconDataUrl(
      image,
      {
        maxDataUrlLength: MAX_REPO_ICON_DATA_URL_BYTES,
        maxDecodeEdgePx: remote ? MAX_REMOTE_DECODE_EDGE_PX : MAX_LOCAL_DECODE_EDGE_PX,
        encodedEdgesPx: ENCODED_EDGES_PX
      },
      this.options.encoder()
    )
  }

  private async fetchLimited(url: string): Promise<FetchedRepoIcon | null> {
    if (this.activeFetches < MAX_CONCURRENT_FETCHES) {
      this.activeFetches += 1
    } else {
      // Why no increment after waking: the finishing fetch hands over its slot.
      await new Promise<void>((resolve) => this.fetchQueue.push(resolve))
    }
    try {
      return await fetchRemoteRepoIcon(url, this.options.fetch, this.options.fetchTimeoutMs)
    } finally {
      const next = this.fetchQueue.shift()
      if (next) {
        next()
      } else {
        this.activeFetches -= 1
      }
    }
  }

  private remember(id: string, dataUrl: string | null): void {
    this.forget(id)
    // Why a floor: misses must count too, or they could pile up uncapped.
    const bytes = (dataUrl?.length ?? 0) + CACHE_ENTRY_OVERHEAD_BYTES
    const ttl = dataUrl ? SUCCESS_TTL_MS : FAILURE_TTL_MS
    this.cache.set(id, { dataUrl, expiresAt: this.now() + ttl, bytes })
    this.cacheBytes += bytes
    for (const oldest of this.cache.keys()) {
      if (this.cacheBytes <= MAX_CACHE_BYTES) {
        break
      }
      this.forget(oldest)
    }
  }

  private forget(id: string): void {
    const entry = this.cache.get(id)
    if (entry) {
      this.cacheBytes -= entry.bytes
      this.cache.delete(id)
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }
}
