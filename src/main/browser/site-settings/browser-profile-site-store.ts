import { app } from 'electron'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isUnreadableError } from '#shared/secure-storage/secure-file'
import { durableWriteTempPath, writeFileDurableSync } from '../../filesystem/durable-file-write'

export type BrowserProfileSiteStore<Entry> = {
  configure: (profileDirectory: string) => void
  get: (profileId: string, site: string) => Entry | undefined
  /** `change` gets the saved entry and returns the next one; null forgets the site. */
  update: (
    profileId: string,
    site: string,
    change: (current: Entry | undefined) => Entry | null
  ) => void
  /** False while a change is only in memory. */
  isSaved: () => boolean
  list: (profileId: string) => [site: string, entry: Entry][]
  forget: (profileId: string) => void
}

type StoredSites<Entry> = Record<string, Record<string, Entry>>
/** Returns its argument when nothing changes. */
type SitesChange<Entry> = (sites: StoredSites<Entry>) => StoredSites<Entry>

export function createBrowserProfileSiteStore<Entry>({
  fileName,
  description,
  parseEntry
}: {
  fileName: string
  description: string
  parseEntry: (value: unknown, site: string) => Entry | null
}): BrowserProfileSiteStore<Entry> {
  let filePathOverride: string | null = null
  let cached: { path: string; sites: StoredSites<Entry>; unsaved?: true } | null = null
  // Changes made while the file could not be read, for the saved sites once it can.
  let waiting: { path: string; sites: StoredSites<Entry>; changes: SitesChange<Entry>[] } | null =
    null

  // Resolve the fallback path lazily so profile configuration can override it.
  const storePath = (): string => filePathOverride ?? join(app.getPath('userData'), fileName)

  const parse = (raw: string): StoredSites<Entry> => {
    const parsed: unknown = JSON.parse(raw)
    const stored: StoredSites<Entry> = {}
    if (!parsed || typeof parsed !== 'object' || !('profiles' in parsed)) {
      return stored
    }
    const { profiles } = parsed
    if (!profiles || typeof profiles !== 'object') {
      return stored
    }
    for (const [profileId, sites] of Object.entries(profiles)) {
      if (!sites || typeof sites !== 'object') {
        continue
      }
      const parsedSites: Record<string, Entry> = {}
      for (const [site, value] of Object.entries(sites)) {
        const entry = parseEntry(value, site)
        if (entry !== null) {
          parsedSites[site] = entry
        }
      }
      stored[profileId] = parsedSites
    }
    return stored
  }

  const load = (): StoredSites<Entry> => {
    let path: string
    try {
      path = storePath()
    } catch {
      return {}
    }
    if (cached?.path === path) {
      return cached.sites
    }
    let sites: StoredSites<Entry> = {}
    try {
      sites = parse(readFileSync(path, 'utf-8'))
    } catch (error) {
      // The sites are still in the file; caching none would let the next change replace them all.
      if (isUnreadableError(error)) {
        if (waiting?.path !== path) {
          console.warn(`[browser] Could not read ${description}:`, error)
          waiting = { path, sites, changes: [] }
        }
        return waiting.sites
      }
    }
    cached = { path, sites }
    const changes = waiting?.path === path ? waiting.changes : []
    waiting = null
    const changed = changes.reduce((current, change) => change(current), sites)
    if (changed !== sites) {
      persist(changed)
    }
    return changed
  }

  const persist = (sites: StoredSites<Entry>): void => {
    try {
      const path = storePath()
      cached = { path, sites, unsaved: true }
      mkdirSync(dirname(path), { recursive: true })
      writeFileDurableSync(
        durableWriteTempPath(path),
        path,
        `${JSON.stringify({ version: 1, profiles: sites }, null, 2)}\n`
      )
      cached = { path, sites }
    } catch (error) {
      // Keep cached site preferences usable when a disk write fails.
      console.error(`[browser] Could not save ${description}:`, error)
    }
  }

  const apply = (change: SitesChange<Entry>): void => {
    const sites = load()
    const next = change(sites)
    if (waiting) {
      waiting.sites = next
      // Kept even when nothing changed: the saved sites can still hold what it removes.
      waiting.changes.push(change)
    } else if (next !== sites || cached?.unsaved) {
      persist(next)
    }
  }

  return {
    configure: (profileDirectory) => {
      filePathOverride = join(profileDirectory, fileName)
    },
    get: (profileId, site) => load()[profileId]?.[site],
    update: (profileId, site, change) =>
      apply((stored) => {
        const current = stored[profileId]?.[site]
        const entry = change(current)
        if (entry === (current ?? null)) {
          return stored
        }
        const sites = { ...stored[profileId] }
        if (entry === null) {
          delete sites[site]
        } else {
          sites[site] = entry
        }
        return { ...stored, [profileId]: sites }
      }),
    isSaved: () => !waiting?.changes.length && !cached?.unsaved,
    list: (profileId) =>
      Object.entries(load()[profileId] ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    forget: (profileId) =>
      apply((stored) => {
        if (!(profileId in stored)) {
          return stored
        }
        const { [profileId]: _forgotten, ...rest } = stored
        return rest
      })
  }
}
