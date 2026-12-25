import { createHash } from 'node:crypto'
import {
  PLUGIN_IMAGE_MIME,
  readPluginImageHeader
} from '../../../shared/plugins/images/plugin-image-format'
import { PLUGIN_REGISTERED_IMAGE_MAX_BYTES } from '../../../shared/plugins/images/plugin-registered-image'

/** What one plugin may keep registered at once; the oldest unused images go first past it. */
export const PLUGIN_REGISTERED_IMAGES_PLUGIN_MAX_BYTES = 64 * 1024 * 1024
/** What every plugin together may keep, so many plugins cannot add up past one plugin's cost. */
export const PLUGIN_REGISTERED_IMAGES_TOTAL_MAX_BYTES = 256 * 1024 * 1024

export type PluginRegisteredImage = { contentType: string; bytes: Uint8Array }

export type PluginImageRegistration =
  | { ok: true; sha256: string }
  | { ok: false; reason: 'too_large' | 'invalid_image' }

type Entry = PluginRegisteredImage & { pluginKey: string }

type PluginApprovalEvents = {
  onChanged(listener: () => void): () => void
  findApprovedPlugin(pluginKey: string, allowRefreshPause: boolean): unknown
}

/**
 * Images plugin workers registered for their components panels, in main's memory only. Why not
 * tied to the worker: Orca reaps idle workers while their panels stay open, and the panel must
 * keep its pictures. Why checked here: the worker is not trusted, so each image passes the same
 * header check as a plugin's declared images (a static PNG, JPEG or WebP within bounds) before
 * any decoder sees it. A plugin reads only its own images; least recently used ones are dropped
 * past the caps, and a panel then shows the missing-image placeholder until the worker registers
 * it again.
 */
export class PluginRegisteredImages {
  // Map order is recency: a read or a repeat registration moves the entry to the end.
  private readonly entries = new Map<string, Entry>()
  private readonly pluginBytes = new Map<string, number>()
  private totalBytes = 0

  constructor(
    private readonly limits = {
      pluginMaxBytes: PLUGIN_REGISTERED_IMAGES_PLUGIN_MAX_BYTES,
      totalMaxBytes: PLUGIN_REGISTERED_IMAGES_TOTAL_MAX_BYTES
    }
  ) {}

  register(pluginKey: string, data: ArrayBuffer | Uint8Array): PluginImageRegistration {
    // Copied: a view may share a larger buffer, and the caller keeps its own.
    const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data.slice(0))
    if (bytes.byteLength > PLUGIN_REGISTERED_IMAGE_MAX_BYTES) {
      return { ok: false, reason: 'too_large' }
    }
    const info = readPluginImageHeader(bytes)
    if (typeof info === 'string') {
      return { ok: false, reason: 'invalid_image' }
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const key = entryKey(pluginKey, sha256)
    const known = this.entries.get(key)
    if (known) {
      this.touch(key, known)
      return { ok: true, sha256 }
    }
    this.add(key, { pluginKey, contentType: PLUGIN_IMAGE_MIME[info.format], bytes })
    return { ok: true, sha256 }
  }

  read(pluginKey: string, sha256: string): PluginRegisteredImage | null {
    const key = entryKey(pluginKey, sha256)
    const entry = this.entries.get(key)
    if (!entry) {
      return null
    }
    this.touch(key, entry)
    return { contentType: entry.contentType, bytes: entry.bytes }
  }

  /** Drops the images of every plugin `keeps` rejects: it was disabled or removed. */
  prune(keeps: (pluginKey: string) => boolean): void {
    for (const [key, entry] of this.entries) {
      if (!keeps(entry.pluginKey)) {
        this.remove(key, entry)
      }
    }
  }

  /** Disable and removal both notify a change; a refresh in flight is not one of them. */
  pruneOnChange(plugins: PluginApprovalEvents): () => void {
    return plugins.onChanged(() =>
      this.prune((pluginKey) => !!plugins.findApprovedPlugin(pluginKey, true))
    )
  }

  private touch(key: string, entry: Entry): void {
    this.entries.delete(key)
    this.entries.set(key, entry)
  }

  private add(key: string, entry: Entry): void {
    const size = entry.bytes.byteLength
    this.evict(
      (candidate) => candidate.pluginKey === entry.pluginKey,
      () => (this.pluginBytes.get(entry.pluginKey) ?? 0) + size > this.limits.pluginMaxBytes
    )
    this.evict(
      () => true,
      () => this.totalBytes + size > this.limits.totalMaxBytes
    )
    this.entries.set(key, entry)
    this.pluginBytes.set(entry.pluginKey, (this.pluginBytes.get(entry.pluginKey) ?? 0) + size)
    this.totalBytes += size
  }

  private evict(matches: (entry: Entry) => boolean, over: () => boolean): void {
    for (const [key, entry] of this.entries) {
      if (!over()) {
        return
      }
      if (matches(entry)) {
        this.remove(key, entry)
      }
    }
  }

  private remove(key: string, entry: Entry): void {
    this.entries.delete(key)
    const size = entry.bytes.byteLength
    const left = (this.pluginBytes.get(entry.pluginKey) ?? 0) - size
    if (left > 0) {
      this.pluginBytes.set(entry.pluginKey, left)
    } else {
      this.pluginBytes.delete(entry.pluginKey)
    }
    this.totalBytes -= size
  }
}

function entryKey(pluginKey: string, sha256: string): string {
  return `${pluginKey}\0${sha256}`
}
