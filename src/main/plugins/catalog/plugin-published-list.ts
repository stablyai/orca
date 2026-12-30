import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import { errorMessage } from '#shared/errors/error-message'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'
import { fetchBoundedJson } from './plugin-bounded-json-fetch'

const DOWNLOAD_LIMIT = 4 * 1024 * 1024
// Why: revocations must reach sessions that stay open for days, not only fresh launches.
const PLUGIN_PUBLISHED_LIST_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000
// Why: a failed refresh must not leave revocations hours stale until the next interval.
const RETRY_MS = 15 * 60 * 1000
const RETRY_CAP_MS = 2 * 60 * 60 * 1000
// Why: refreshes are chained, so one stalled request would block every later one.
const FETCH_TIMEOUT_MS = 30_000
/** Publisher clocks and client clocks disagree by minutes, never by days. */
const FUTURE_SKEW_MS = 24 * 60 * 60 * 1000

type PublishedList = { generatedAt: string }

/** A list Orca publishes about plugins. */
export type PluginPublishedListKind<List extends PublishedList> = {
  /** For logs and errors. */
  label: string
  url: string
  /** In the plugin data folder. */
  fileName: string
  schema: z.ZodType<List>
  /** What to keep of the list Orca has when a newer one comes; the newer one alone by default. */
  merge?: (current: List, fetched: List) => List
}

/** The last accepted list on disk, or null when there never was one. */
export async function readPluginPublishedList<List extends PublishedList>(
  { label, fileName, schema }: PluginPublishedListKind<List>,
  pluginsDataDir: string
): Promise<List | null> {
  try {
    const chunks: Buffer[] = []
    let totalBytes = 0
    for await (const chunk of createReadStream(join(pluginsDataDir, fileName))) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += bytes.byteLength
      if (totalBytes > DOWNLOAD_LIMIT) {
        throw new Error(`${label} exceeds its size limit`)
      }
      chunks.push(bytes)
    }
    return schema.parse(JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw new Error(`cached ${label} is invalid: ${errorMessage(error)}`, { cause: error })
  }
}

/** Keeps one published list: from disk at the start, from the network while plugins are on. A list
 *  that cannot be loaded, is older or makes no sense leaves the one Orca has in force. */
export class PluginPublishedList<List extends PublishedList> {
  private readonly listeners = new Set<() => void>()
  private currentList: List | null = null
  private loadPromise: Promise<void> | null = null
  private periodicTimer: ReturnType<typeof setInterval> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private refreshChain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly kind: PluginPublishedListKind<List>,
    private readonly pluginsDataDir: string,
    private readonly fetcher: typeof fetch = mainSessionFetch
  ) {}

  async initialize(): Promise<void> {
    this.loadPromise ??= readPluginPublishedList(this.kind, this.pluginsDataDir)
      .then((list) => {
        this.currentList = list
      })
      .catch((error) => {
        // Invalid cache cannot block startup; network refresh can still restore revocations.
        console.warn(`[plugins] ignoring invalid cached ${this.kind.label}:`, error)
        this.currentList = null
      })
    await this.loadPromise
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  protected get list(): List | null {
    return this.currentList
  }

  refresh(): Promise<List> {
    const refresh = this.refreshChain.catch(() => undefined).then(() => this.performRefresh())
    this.refreshChain = refresh
    refresh.then(
      () => {
        this.failures = 0
      },
      () => this.scheduleRetry()
    )
    return refresh
  }

  private scheduleRetry(): void {
    if (!this.periodicTimer || this.retryTimer) {
      return
    }
    this.failures += 1
    const delay = Math.min(RETRY_MS * 2 ** (this.failures - 1), RETRY_CAP_MS)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.refreshInBackground()
    }, delay)
    this.retryTimer.unref?.()
  }

  /** Keeps a background refresh running while plugins are on; stops it when they are off. */
  syncPeriodicRefresh(
    enabled: boolean,
    intervalMs = PLUGIN_PUBLISHED_LIST_REFRESH_INTERVAL_MS
  ): void {
    if (!enabled) {
      this.dispose()
      return
    }
    if (this.periodicTimer) {
      return
    }
    this.periodicTimer = setInterval(() => this.refreshInBackground(), intervalMs)
    this.periodicTimer.unref?.()
  }

  private refreshInBackground(): void {
    void this.refresh().catch((error) =>
      console.warn(`[plugins] failed to refresh ${this.kind.label}; using cached state:`, error)
    )
  }

  dispose(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  private async performRefresh(): Promise<List> {
    await this.initialize()
    const { label, fileName, merge, schema } = this.kind
    const fetched = await this.fetchList()
    if (Date.parse(fetched.generatedAt) > Date.now() + FUTURE_SKEW_MS) {
      // It would permanently suppress every later list.
      throw new Error(`refusing a ${label} generated too far in the future`)
    }
    const current = this.currentList
    if (current && Date.parse(fetched.generatedAt) < Date.parse(current.generatedAt)) {
      throw new Error(`refusing to replace the ${label} with an older snapshot`)
    }
    const next = current && merge ? merge(current, fetched) : fetched
    const text = `${JSON.stringify(next, null, 2)}\n`
    if (Buffer.byteLength(text) > DOWNLOAD_LIMIT || !schema.safeParse(next).success) {
      // Put together it can outgrow what the next start reads back.
      throw new Error(`refusing a ${label} that Orca could not load again`)
    }
    const filePath = join(this.pluginsDataDir, fileName)
    await mkdir(dirname(filePath), { recursive: true })
    await writePluginFileAtomically(filePath, text)
    this.currentList = next
    for (const listener of this.listeners) {
      listener()
    }
    return next
  }

  private async fetchList(): Promise<List> {
    const { label, url, schema } = this.kind
    const json = await fetchBoundedJson(this.fetcher, url, {
      label,
      maxBytes: DOWNLOAD_LIMIT,
      timeoutMs: FETCH_TIMEOUT_MS
    })
    try {
      return schema.parse(json)
    } catch (error) {
      throw new Error(`invalid ${label} response: ${errorMessage(error)}`, { cause: error })
    }
  }
}
