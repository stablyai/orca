import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { splitQualifiedPluginKey } from '../../../shared/plugins/catalog/plugin-marketplace'
import type {
  PluginUpdateHold,
  PluginUpdateReviewNotice,
  PluginUpdateReviewSettlement
} from '../../../shared/plugins/catalog/plugin-update-policy'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'

const notifiedSchema = lazyZodSchema(() => z.record(z.string().max(256), z.string().max(256)))

type PluginUpdateReviewNoticesOptions = {
  pluginsDataDir: string
  /** The auto-updater's current holds; re-read on every take so a resolved hold is never told. */
  getHeld: () => Readonly<Record<string, PluginUpdateHold>>
  /** Installed name for the toast; null drops the notice (plugin gone since the pass). */
  findName: (pluginKey: string) => string | null
  isKillListed: (pluginKey: string) => boolean
  /** Ask surviving windows to take released offers. */
  onReleased: (owner: number) => void
}

type Offer = { id: number; version: string; document: AbortSignal; recovery: boolean }

/**
 * Tells the user once per plugin version that an automatic update is waiting for their review.
 * Why persisted: a restart or reopened window must not repeat a version already told; a newer
 * version is told again. Why taken by the renderer: a pass can finish while no window is open.
 * Why told only once shown: a window whose toast fails to load must not use up the one telling.
 */
export class PluginUpdateReviewNotices {
  private readonly filePath: string
  private notified: Record<string, string> | null = null
  // Why in memory only: an offer lost to a crash or quit is told again on the next launch.
  private readonly offered = new Map<string, Offer>()
  private readonly owners = new WeakSet<AbortSignal>()
  private nextOfferId = 0
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: PluginUpdateReviewNoticesOptions) {
    this.filePath = join(options.pluginsDataDir, 'plugin-update-review-notified.json')
  }

  take(
    owner: number,
    document: AbortSignal,
    recovery = false
  ): Promise<PluginUpdateReviewNotice[]> {
    if (!document.aborted && !this.owners.has(document)) {
      this.owners.add(document)
      document.addEventListener(
        'abort',
        () => {
          void this.serialize(() => this.releaseDocument(owner, document))
        },
        { once: true }
      )
    }
    return this.serialize(() => this.takeNow(document, recovery))
  }

  /**
   * The window says what became of notices it took: shown records them as told; otherwise they are
   * offered again on the next take. Only that window's current offers count.
   */
  settle(
    owner: number,
    document: AbortSignal,
    settled: PluginUpdateReviewSettlement
  ): Promise<void> {
    if (document.aborted) {
      return Promise.resolve()
    }
    // Keep a confirmation admitted before document loss ahead of the queued release.
    return this.serialize(() => this.settleNow(owner, document, settled))
  }

  private serialize<T>(run: () => T | Promise<T>): Promise<T> {
    const next = this.queue.then(run)
    this.queue = next.catch(() => undefined)
    return next
  }

  private releaseDocument(owner: number, document: AbortSignal): void {
    let released = false
    for (const [pluginKey, offer] of this.offered) {
      if (offer.document === document) {
        this.offered.delete(pluginKey)
        released = true
      }
    }
    if (released) {
      this.options.onReleased(owner)
    }
  }

  private async takeNow(
    document: AbortSignal,
    recovery: boolean
  ): Promise<PluginUpdateReviewNotice[]> {
    const notified = await this.read()
    if (document.aborted) {
      return []
    }
    const notices: PluginUpdateReviewNotice[] = []
    for (const [pluginKey, hold] of Object.entries(this.options.getHeld())) {
      if (notified[pluginKey] === hold.version || this.options.isKillListed(pluginKey)) {
        continue
      }
      const offer = this.offered.get(pluginKey)
      if (offer?.version === hold.version && !offer.document.aborted) {
        continue
      }
      const publisher = splitQualifiedPluginKey(pluginKey)?.publisher
      const name = this.options.findName(pluginKey)
      if (!publisher || !name) {
        continue
      }
      const id = ++this.nextOfferId
      notices.push({ ...hold, offerId: id, pluginKey, name, publisher })
      this.offered.set(pluginKey, { id, version: hold.version, document, recovery })
    }
    return notices
  }

  private async settleNow(
    owner: number,
    document: AbortSignal,
    settled: PluginUpdateReviewSettlement
  ): Promise<void> {
    const notified = await this.read()
    const told: Record<string, string> = {}
    let retry = false
    for (const { pluginKey, offerId } of settled.notices) {
      const offer = this.offered.get(pluginKey)
      if (offer?.id !== offerId || offer.document !== document) {
        continue
      }
      this.offered.delete(pluginKey)
      if (settled.shown) {
        told[pluginKey] = offer.version
      } else if (!offer.recovery) {
        retry = true
      }
    }
    // Cap automatic handoffs after a failed load so broken windows cannot bounce the same hold.
    if (retry) {
      this.options.onReleased(owner)
    }
    if (Object.keys(told).length === 0) {
      return
    }
    const next = { ...notified, ...told }
    this.notified = next
    try {
      await mkdir(dirname(this.filePath), { recursive: true })
      await writePluginFileAtomically(this.filePath, `${JSON.stringify(next, null, 2)}\n`)
    } catch (error) {
      // Why still recorded: the cache keeps this session quiet; at worst a restart tells once more.
      console.warn('[plugins] failed to record update review notices:', error)
    }
  }

  private async read(): Promise<Record<string, string>> {
    if (!this.notified) {
      const raw = await readFile(this.filePath, 'utf8').catch(() => null)
      const parsed = raw ? notifiedSchema.safeParse(safeJson(raw)) : null
      // Why reset on damage: a lost record only repeats a notice, it never hides one.
      this.notified = parsed?.success ? parsed.data : {}
    }
    return this.notified
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}
