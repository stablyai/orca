import { join } from 'node:path'
import { readFetchResponseTextWithinLimit } from '../../shared/network/fetch-response-body'
import {
  readNodeFileSyncWithinLimit,
  readNodeFileWithinLimit
} from '../../shared/file-content/node-bounded-file-reader'
import { getVersionChannel, MAIN_RELEASE_REPO } from '../../shared/updater/release-channel'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'

const REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 30_000

export type ReleaseAssetPolicyChannel = 'next' | 'stable'

export type ReleaseAssetPolicyParse<P> = { ok: true; policy: P } | { ok: false; error: string }

/** A JSON policy fetched from a GitHub release asset or raw repo URL, shared or channel-specific. */
export type ReleaseAssetPolicySpec<P extends { revision: number }> = {
  /** Log prefix and file stem, e.g. `wsl-hosts-policy`. */
  name: string
  maxBytes: number
  parse: (text: string) => ReleaseAssetPolicyParse<P>
} & (
  | {
      /** A fixed tag shares the policy and cache between stable and prerelease builds. */
      releaseTag: string | ((channel: ReleaseAssetPolicyChannel) => string)
      assetName: string
      assetUrl?: undefined
    }
  | {
      /** Direct policy URL (e.g. raw.githubusercontent.com); a function scopes the cache per channel. */
      assetUrl: string | ((channel: ReleaseAssetPolicyChannel) => string)
      releaseTag?: undefined
      assetName?: undefined
    }
)

export function releaseAssetPolicyChannelForAppVersion(
  appVersion: string
): ReleaseAssetPolicyChannel | null {
  const channel = getVersionChannel(appVersion)
  if (!channel) {
    return null
  }
  return channel === 'stable' ? 'stable' : 'next'
}

// A fixed CDN/release-asset URL: no API rate limit, and stable can be switched apart from prereleases.
export function releaseAssetPolicyDownloadUrl<P extends { revision: number }>(
  spec: ReleaseAssetPolicySpec<P>,
  channel: ReleaseAssetPolicyChannel
): string {
  if (spec.assetUrl !== undefined) {
    return typeof spec.assetUrl === 'string' ? spec.assetUrl : spec.assetUrl(channel)
  }
  const tag = typeof spec.releaseTag === 'string' ? spec.releaseTag : spec.releaseTag(channel)
  return `https://github.com/${MAIN_RELEASE_REPO}/releases/download/${tag}/${spec.assetName}`
}

// Shared userData must not apply a prerelease-only switch to stable builds.
export function releaseAssetPolicyCacheFileName<P extends { revision: number }>(
  spec: ReleaseAssetPolicySpec<P>,
  channel: ReleaseAssetPolicyChannel
): string {
  const isShared =
    spec.assetUrl !== undefined
      ? typeof spec.assetUrl === 'string'
      : typeof spec.releaseTag === 'string'
  return isShared ? `${spec.name}.json` : `${spec.name}-${channel}.json`
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** The last policy a download cached, read synchronously so a startup gate can use it. */
export function readCachedReleaseAssetPolicy<P extends { revision: number }>(
  spec: ReleaseAssetPolicySpec<P>,
  userDataPath: string,
  appVersion: string
): P | null {
  const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
  if (!channel) {
    return null
  }
  try {
    const { buffer } = readNodeFileSyncWithinLimit(
      join(userDataPath, releaseAssetPolicyCacheFileName(spec, channel)),
      spec.maxBytes,
      { regularFileOnly: true }
    )
    const parsed = spec.parse(buffer.toString('utf8'))
    if (!parsed.ok) {
      console.warn(`[${spec.name}] cached policy ignored: ${parsed.error}`)
      return null
    }
    return parsed.policy
  } catch (error) {
    if (!isMissingFile(error)) {
      console.warn(`[${spec.name}] cached policy unreadable: ${describeError(error)}`)
    }
    return null
  }
}

/** The same, read without blocking, for work that runs off the startup path. */
export async function readCachedReleaseAssetPolicyAsync<P extends { revision: number }>(
  spec: ReleaseAssetPolicySpec<P>,
  userDataPath: string,
  appVersion: string
): Promise<P | null> {
  const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
  if (!channel) {
    return null
  }
  try {
    const { buffer } = await readNodeFileWithinLimit(
      join(userDataPath, releaseAssetPolicyCacheFileName(spec, channel)),
      spec.maxBytes,
      { regularFileOnly: true }
    )
    const parsed = spec.parse(buffer.toString('utf8'))
    return parsed.ok ? parsed.policy : null
  } catch {
    return null
  }
}

function newerPolicy<P extends { revision: number }>(left: P | null, right: P | null): P | null {
  return left && (!right || left.revision >= right.revision) ? left : right
}

export type ReleaseAssetPolicyLiveUpdateDeps<P> = {
  userDataPath: string
  appVersion: string
  /** Unpackaged dev and test runs never download. */
  isPackaged: boolean
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  /**
   * Each successful download, with the policy now in force (the newer of it and the cache) and
   * what the download itself held, which may be older.
   */
  onFetched?: (policy: P, downloaded: P) => void
  /** Each failed download: `unavailable` (network, HTTP, unpublished) or `rejected` (unparseable). */
  onFailed?: (reason: 'unavailable' | 'rejected') => void
}

type FetchPolicyResult =
  | { kind: 'ok'; text: string; etag: string | null }
  | { kind: 'not-modified' }
  | { kind: 'failed' }

/**
 * Keeps a release-asset policy's cache current. Failures keep the cache; a revision no newer than
 * the cached one never replaces it, so a stale mirror or replayed file can't undo a newer switch.
 */
export class ReleaseAssetPolicyLiveUpdater<P extends { revision: number }> {
  private channel: ReleaseAssetPolicyChannel | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private fetched: { policy: P; downloaded: P; at: number } | null = null
  // The newest policy this process has known, so a cache write that failed can't let an older
  // download win later.
  private newest: P | null = null
  // The downloaded text of `newest` while a cache write is still needed; null once disk is current.
  private newestText: string | null = null
  private etag: string | null = null
  private etagDownloaded: P | null = null
  // One refresh at a time, so the cache is never published out of order.
  private refreshing: Promise<void> = Promise.resolve()

  constructor(
    private readonly spec: ReleaseAssetPolicySpec<P>,
    private readonly deps: ReleaseAssetPolicyLiveUpdateDeps<P>
  ) {}

  async start(): Promise<void> {
    this.stop()
    if (!this.deps.isPackaged) {
      return
    }
    this.channel = releaseAssetPolicyChannelForAppVersion(this.deps.appVersion)
    if (!this.channel) {
      return
    }
    this.timer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS)
    this.timer.unref?.()
    await this.refresh()
  }

  stop(): void {
    this.channel = null
    this.etag = null
    this.etagDownloaded = null
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /**
   * The policy in force when the last download succeeded, what that download itself held (older
   * than `policy` when the cache won), and when; null after a failed one.
   */
  lastFetched(): { policy: P; downloaded: P; at: number } | null {
    return this.fetched
  }

  /** The newest policy known, downloaded this run or cached, even after a failed download. */
  async newestKnown(): Promise<P | null> {
    return newerPolicy(
      await readCachedReleaseAssetPolicyAsync(
        this.spec,
        this.deps.userDataPath,
        this.deps.appVersion
      ),
      this.newest
    )
  }

  /** Waits for any refresh already running, then downloads again. */
  refresh(): Promise<void> {
    const run = this.refreshing.then(() => this.refreshNow())
    this.refreshing = run.catch(() => {})
    return run
  }

  private async refreshNow(): Promise<void> {
    const channel = this.channel
    if (!channel) {
      return
    }
    const fetched = await this.fetchText(channel)
    if (this.channel !== channel) {
      return
    }
    if (fetched.kind === 'not-modified') {
      if (this.newest !== null && this.etagDownloaded !== null) {
        this.fetched = {
          policy: this.newest,
          downloaded: this.etagDownloaded,
          at: Date.now()
        }
        this.deps.onFetched?.(this.newest, this.etagDownloaded)
      }
      return
    }
    const parsed = fetched.kind === 'ok' ? this.spec.parse(fetched.text) : null
    if (fetched.kind !== 'ok' || !parsed?.ok) {
      if (parsed && !parsed.ok) {
        this.warn(`download rejected: ${parsed.error}`)
      }
      this.fetched = null
      this.deps.onFailed?.(parsed ? 'rejected' : 'unavailable')
      return
    }
    const text = fetched.text
    // Async read keeps 4-hour policy refreshes off the main event loop.
    const cached = await readCachedReleaseAssetPolicyAsync(
      this.spec,
      this.deps.userDataPath,
      this.deps.appVersion
    )
    if (this.channel !== channel) {
      return
    }
    const known = newerPolicy(cached, this.newest)
    const stale = known !== null && parsed.policy.revision <= known.revision
    const policy = stale ? known : parsed.policy
    if (policy !== this.newest) {
      this.newestText = policy === parsed.policy ? text : null
    }
    this.newest = policy
    this.etag = fetched.etag
    this.etagDownloaded = fetched.etag !== null ? parsed.policy : null
    this.fetched = { policy, downloaded: parsed.policy, at: Date.now() }
    // Before the write, so the policy applies this run even if caching it fails.
    this.deps.onFetched?.(policy, parsed.policy)
    // Against the file, not memory: a write that failed earlier is retried by the next download,
    // always with the text of the policy in force, never a same-revision download's.
    const policyText = policy === parsed.policy ? text : this.newestText
    if (policyText === null || (cached !== null && policy.revision <= cached.revision)) {
      this.newestText = null
      return
    }
    try {
      // The validated text, not the parsed object: parsing strips fields this build doesn't know,
      // and an equal revision never rewrites the cache, so a newer build would never see them.
      await writePluginFileAtomically(
        join(this.deps.userDataPath, releaseAssetPolicyCacheFileName(this.spec, channel)),
        policyText
      )
      this.newestText = null
    } catch (error) {
      this.warn(`downloaded policy not cached: ${describeError(error)}`)
    }
  }

  private warn(message: string): void {
    console.warn(`[${this.spec.name}] ${message}`)
  }

  private async fetchText(channel: ReleaseAssetPolicyChannel): Promise<FetchPolicyResult> {
    try {
      const canUseEtag =
        this.etag !== null &&
        this.newest !== null &&
        this.etagDownloaded !== null &&
        this.newestText === null
      const response = await this.deps.fetch(releaseAssetPolicyDownloadUrl(this.spec, channel), {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        ...(canUseEtag ? { headers: { 'If-None-Match': this.etag! } } : {})
      })
      if (response.status === 304 && canUseEtag) {
        await response.body?.cancel().catch(() => undefined)
        return { kind: 'not-modified' }
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        // Unpublished (404) is the normal state.
        if (response.status !== 404) {
          this.warn(`download failed: HTTP ${response.status}`)
        }
        return { kind: 'failed' }
      }
      const text = await readFetchResponseTextWithinLimit(response, this.spec.maxBytes)
      return { kind: 'ok', text, etag: response.headers?.get?.('etag') ?? null }
    } catch (error) {
      this.warn(`download failed: ${describeError(error)}`)
      return { kind: 'failed' }
    }
  }
}
