import { app } from 'electron'
import { currentBrowserRoutePartitionBindingStore } from '../../routing/partitions/browser-route-partition-binding-runtime'
import { isBrowserRoutePartitionRetiring } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BROWSER_FAMILY_LABELS } from '../../../../shared/browser/browser-family-labels'
import type { BrowserSessionProfileSource } from '../../../../shared/browser/workspaces/browser-workspace-types'

/** Keep import badges on this desktop because its route jars are absent from server profile records.
 *  Keyed by route: a paired server's environment id, or `sshCookieImportRoute(targetId)`. */
const FILE_NAME = 'client-route-cookie-import-sources.json'
const MAX_ENTRIES = 128

type StoredSource = BrowserSessionProfileSource & { partition: string }
type StoredSources = Record<string, StoredSource>

let loaded: Promise<StoredSources> | null = null
// Why: each change reads the previous one's result, so overlapping import and clear can't drop a write.
let changes: Promise<unknown> = Promise.resolve()

function storePath(): string {
  return join(app.getPath('userData'), FILE_NAME)
}

function entryKey(route: string, profileId: string): string {
  return `${route}\u0000${profileId}`
}

/** An SSH host's route jars; environment ids are UUIDs, so they never collide with this. */
export function sshCookieImportRoute(targetId: string): string {
  return `ssh:${targetId}`
}

function isStoredSource(value: unknown): value is StoredSource {
  return (
    value !== null &&
    typeof value === 'object' &&
    'partition' in value &&
    typeof value.partition === 'string' &&
    'browserFamily' in value &&
    typeof value.browserFamily === 'string' &&
    Object.hasOwn(BROWSER_FAMILY_LABELS, value.browserFamily) &&
    'importedAt' in value &&
    typeof value.importedAt === 'number' &&
    (!('profileName' in value) || typeof value.profileName === 'string')
  )
}

function parseSources(raw: string): StoredSources {
  const parsed: unknown = JSON.parse(raw)
  const sources: StoredSources = {}
  if (parsed && typeof parsed === 'object') {
    for (const [key, value] of Object.entries(parsed)) {
      if (isStoredSource(value)) {
        sources[key] = value
      }
    }
  }
  return sources
}

function load(): Promise<StoredSources> {
  // A missing or corrupt file must never block cookie import or clear.
  loaded ??= readFile(storePath(), 'utf-8')
    .then(parseSources)
    .catch((): StoredSources => ({}))
  return loaded
}

function change(
  apply: (sources: StoredSources) => StoredSources | null,
  onCommit?: () => void
): Promise<void> {
  const run = changes.then(async () => {
    const next = apply(await load())
    if (!next) {
      return
    }
    loaded = Promise.resolve(next)
    onCommit?.()
    try {
      const path = storePath()
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, JSON.stringify(next))
    } catch {
      // A display-only badge must not make cookie import or clear fail.
    }
  })
  changes = run.catch(() => {})
  return run
}

export function recordClientRouteCookieImportSource(args: {
  route: string
  profileId: string
  partition: string
  source: BrowserSessionProfileSource
  isAuthorized?: () => boolean
  onCommit?: () => void
}): Promise<void> {
  return change((sources) => {
    if (args.isAuthorized && !args.isAuthorized()) {
      return null
    }
    const next: StoredSources = {
      ...sources,
      [entryKey(args.route, args.profileId)]: { ...args.source, partition: args.partition }
    }
    const keys = Object.keys(next)
    if (keys.length > MAX_ENTRIES) {
      const byAge = keys.sort((a, b) => (next[a]?.importedAt ?? 0) - (next[b]?.importedAt ?? 0))
      for (const key of byAge.slice(0, keys.length - MAX_ENTRIES)) {
        delete next[key]
      }
    }
    return next
  }, args.onCommit)
}

export function forgetClientRouteCookieImportSource(partition: string): Promise<void> {
  return change((sources) => {
    const entries = Object.entries(sources)
    const retained = entries.filter(([, source]) => source.partition !== partition)
    return retained.length === entries.length ? null : Object.fromEntries(retained)
  })
}

export async function clientRouteCookieImportSources(
  route: string,
  boundPartition: (
    profileId: string,
    bindings: ReturnType<typeof currentBrowserRoutePartitionBindingStore>
  ) => string | null
): Promise<Record<string, BrowserSessionProfileSource>> {
  const prefix = `${route}\u0000`
  const entries = Object.entries(await load()).filter(([key]) => key.startsWith(prefix))
  const result: Record<string, BrowserSessionProfileSource> = {}
  if (entries.length === 0) {
    return result
  }
  const bindings = currentBrowserRoutePartitionBindingStore()
  // Resolve all profiles against one binding snapshot, without creating any new bindings.
  bindings.updateBatch(() => {
    for (const [key, { partition, ...source }] of entries) {
      const profileId = key.slice(prefix.length)
      if (
        !isBrowserRoutePartitionRetiring(partition) &&
        boundPartition(profileId, bindings) === partition
      ) {
        result[profileId] = source
      }
    }
  })
  return result
}
