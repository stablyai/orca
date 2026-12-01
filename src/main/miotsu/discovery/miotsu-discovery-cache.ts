import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import {
  miotsuConnectionKey,
  miotsuConnectionKeyId
} from '../../../shared/miotsu/miotsu-connection-key'
import type {
  MiotsuConnectionKey,
  MiotsuPinnedAddresses
} from '../../../shared/miotsu/miotsu-connection-types'

export const MIOTSU_MANIFEST_DEFAULT_TTL_MS = 15 * 60 * 1000
export const MIOTSU_MANIFEST_MAX_TTL_MS = 24 * 60 * 60 * 1000

export type MiotsuCachedManifest = {
  key: MiotsuConnectionKey
  manifest: SaelixConnectManifest
  manifestOrigin: string
  apiOrigin: string
  cacheControl: string | null
  pinnedAddresses: MiotsuPinnedAddresses
  cachedAt: number
  expiresAt: number
}

/** `02-discovery.md` section 10: the smaller of max-age and 24 hours, 15 minutes by default. */
export function miotsuManifestCacheTtlMs(cacheControl: string | null): number {
  if (cacheControl === null) {
    return MIOTSU_MANIFEST_DEFAULT_TTL_MS
  }
  const directives = cacheControl.split(',').map((directive) => directive.trim().toLowerCase())
  if (directives.includes('no-store') || directives.includes('no-cache')) {
    return 0
  }
  const maxAge = directives
    .map((directive) => /^max-age\s*=\s*(\d+)$/.exec(directive))
    .find((match) => match !== null)
  if (maxAge === undefined || maxAge === null) {
    return MIOTSU_MANIFEST_DEFAULT_TTL_MS
  }
  return Math.min(Number(maxAge[1]) * 1000, MIOTSU_MANIFEST_MAX_TTL_MS)
}

/**
 * Validated manifests only. The key is `(installation.id, api origin)`, so a copied installation id
 * on another origin can never read or overwrite this state. A cached manifest is display state, not
 * authorization. REQ-008 and REQ-013.
 */
export class MiotsuManifestCache {
  private readonly entries = new Map<string, MiotsuCachedManifest>()

  get(key: MiotsuConnectionKey, now = Date.now()): MiotsuCachedManifest | null {
    const id = miotsuConnectionKeyId(key)
    const entry = this.entries.get(id)
    if (entry === undefined) {
      return null
    }
    if (now >= entry.expiresAt) {
      this.entries.delete(id)
      return null
    }
    return entry
  }

  set(input: {
    manifest: SaelixConnectManifest
    manifestOrigin: string
    apiOrigin: string
    cacheControl: string | null
    pinnedAddresses: MiotsuPinnedAddresses
    now?: number
    ttlMs?: number
  }): MiotsuCachedManifest {
    const key = miotsuConnectionKey(input.manifest.installation.id, input.apiOrigin)
    const cachedAt = input.now ?? Date.now()
    const ttlMs = input.ttlMs ?? miotsuManifestCacheTtlMs(input.cacheControl)
    const entry: MiotsuCachedManifest = {
      key,
      manifest: input.manifest,
      manifestOrigin: input.manifestOrigin,
      apiOrigin: key.apiOrigin,
      cacheControl: input.cacheControl,
      pinnedAddresses: input.pinnedAddresses,
      cachedAt,
      expiresAt: cachedAt + ttlMs
    }
    if (ttlMs > 0) {
      this.entries.set(miotsuConnectionKeyId(key), entry)
    } else {
      this.entries.delete(miotsuConnectionKeyId(key))
    }
    return entry
  }

  delete(key: MiotsuConnectionKey): void {
    this.entries.delete(miotsuConnectionKeyId(key))
  }

  clear(): void {
    this.entries.clear()
  }

  get size(): number {
    return this.entries.size
  }
}
