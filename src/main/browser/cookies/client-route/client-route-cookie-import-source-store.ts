import { app } from 'electron'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'
import type { BrowserSessionProfileSource } from '../../../../shared/browser/workspaces/browser-workspace-types'

/** Keep import badges on this desktop because its route jars are absent from server profile records.
 *  Keyed by route: a paired server's environment id, or `sshCookieImportRoute(targetId)`. */
const FILE_NAME = 'client-route-cookie-import-sources.json'
const MAX_ENTRIES = 128

type StoredSources = Record<string, BrowserSessionProfileSource>
type PendingMutation = { key: string; value: BrowserSessionProfileSource | null }

let loaded: Promise<StoredSources | null> | null = null
// Keep updates made while the file is unreadable so clears aren't resurrected and imports aren't dropped on recovery.
const pendingMutations = new Map<string, BrowserSessionProfileSource | null>()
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

function parseSources(raw: string): StoredSources {
  const parsed: unknown = JSON.parse(raw)
  const sources: StoredSources = {}
  if (parsed && typeof parsed === 'object') {
    for (const [key, value] of Object.entries(parsed)) {
      if (
        value &&
        typeof value === 'object' &&
        typeof (value as { browserFamily?: unknown }).browserFamily === 'string'
      ) {
        sources[key] = value as BrowserSessionProfileSource
      }
    }
  }
  return sources
}

function load(): Promise<StoredSources | null> {
  if (loaded) {
    return loaded
  }
  // Missing or corrupt files start empty; unreadable files stay uncached so writes don't wipe them.
  const pending: Promise<StoredSources | null> = readFile(storePath(), 'utf-8')
    .then(parseSources)
    .catch((error): StoredSources | null => {
      if (isFileMissing(error) || error instanceof SyntaxError) {
        return {}
      }
      if (loaded === pending) {
        loaded = null
      }
      return null
    })
  loaded = pending
  return pending
}

function applyMutation(
  sources: StoredSources,
  key: string,
  value: BrowserSessionProfileSource | null
): boolean {
  if (value === null) {
    if (!(key in sources)) {
      return false
    }
    delete sources[key]
    return true
  }
  sources[key] = value
  const keys = Object.keys(sources)
  if (keys.length > MAX_ENTRIES) {
    const byAge = keys.sort((a, b) => (sources[a]?.importedAt ?? 0) - (sources[b]?.importedAt ?? 0))
    for (const oldest of byAge.slice(0, keys.length - MAX_ENTRIES)) {
      delete sources[oldest]
    }
  }
  return true
}

function pendingSources(): StoredSources {
  const next: StoredSources = {}
  for (const [key, value] of pendingMutations) {
    applyMutation(next, key, value)
  }
  return next
}

function mutate(mutation: PendingMutation | null): Promise<StoredSources | null> {
  const run = changes.then(async () => {
    const sources = await load()
    if (!sources) {
      if (mutation) {
        pendingMutations.set(mutation.key, mutation.value)
      }
      return null
    }
    if (!mutation && pendingMutations.size === 0) {
      return sources
    }
    const next: StoredSources = { ...sources }
    let changed = false
    for (const [key, value] of pendingMutations) {
      changed = applyMutation(next, key, value) || changed
    }
    pendingMutations.clear()
    if (mutation) {
      changed = applyMutation(next, mutation.key, mutation.value) || changed
    }
    if (!changed) {
      return sources
    }
    loaded = Promise.resolve(next)
    try {
      const path = storePath()
      await mkdir(dirname(path), { recursive: true })
      await writeFileDurable(durableWriteTempPath(path), path, JSON.stringify(next))
    } catch {
      // A display-only badge must not make cookie import or clear fail.
    }
    return next
  })
  changes = run.catch(() => {})
  return run
}

export function recordClientRouteCookieImportSource(args: {
  route: string
  profileId: string
  source: BrowserSessionProfileSource
}): Promise<void> {
  return mutate({ key: entryKey(args.route, args.profileId), value: args.source }).then(() => {})
}

export function forgetClientRouteCookieImportSource(args: {
  route: string
  profileId: string
}): Promise<void> {
  return mutate({ key: entryKey(args.route, args.profileId), value: null }).then(() => {})
}

export async function clientRouteCookieImportSources(
  route: string
): Promise<Record<string, BrowserSessionProfileSource>> {
  const sources = pendingMutations.size > 0 ? await mutate(null) : await load()
  const current = sources ?? pendingSources()
  const prefix = `${route}\u0000`
  const result: Record<string, BrowserSessionProfileSource> = {}
  for (const [key, source] of Object.entries(current)) {
    if (key.startsWith(prefix)) {
      result[key.slice(prefix.length)] = source
    }
  }
  return result
}
