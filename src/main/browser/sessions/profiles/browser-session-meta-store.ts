import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../../filesystem/durable-file-write'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { isFileMissing } from '../../../../shared/errors/errno-code'

export type PendingBrowserCookieImport =
  | string
  | {
      format: string
      path: string
    }

// Session identity comes from the running engine; discard legacy top-level UA fields.
// Retain per-profile userAgentMode for rollback.
export type BrowserSessionMeta = {
  defaultSource: BrowserSessionProfile['source']
  defaultProfileId: string | null
  pendingCookieDbPath: string | null
  pendingCookieImports: Record<string, PendingBrowserCookieImport>
  profiles: BrowserSessionProfile[]
  /** Browser-profile id ('default' included) → enabled extension ids. Kept off the profile wire shape. */
  enabledExtensionIdsByProfileId: Record<string, string[]>
  /** Browser-profile id → extension ids pinned to the browser toolbar, in pin order. */
  pinnedExtensionIdsByProfileId: Record<string, string[]>
}

export type BrowserSessionMetaUpdate =
  | Partial<BrowserSessionMeta>
  | ((current: BrowserSessionMeta) => Partial<BrowserSessionMeta>)

export const BROWSER_SESSION_META_FILE_NAME = 'browser-session-meta.json'

function parseEnabledExtensionIds(value: unknown): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return result
  }
  for (const [profileId, ids] of Object.entries(value)) {
    if (Array.isArray(ids)) {
      result[profileId] = ids.filter((id): id is string => typeof id === 'string')
    }
  }
  return result
}

export type BrowserSessionSnapshot = {
  meta: BrowserSessionMeta
  profilesRead: boolean
  revision?: string
}

export type BrowserExtensionIdLists = Pick<
  BrowserSessionMeta,
  'enabledExtensionIdsByProfileId' | 'pinnedExtensionIdsByProfileId'
>

// Keep both toolbar lists current across profile startup and every atomic write.
const extensionIdsByPath = new Map<string, BrowserExtensionIdLists>()

function cacheExtensionIds(path: string, meta: BrowserSessionMeta): void {
  extensionIdsByPath.set(path, {
    enabledExtensionIdsByProfileId: copyIdLists(meta.enabledExtensionIdsByProfileId),
    pinnedExtensionIdsByProfileId: copyIdLists(meta.pinnedExtensionIdsByProfileId)
  })
}

function copyIdLists(byProfileId: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(byProfileId).map(([id, ids]) => [id, [...ids]]))
}

function emptyBrowserSessionMeta(): BrowserSessionMeta {
  return {
    defaultSource: null,
    defaultProfileId: null,
    pendingCookieDbPath: null,
    pendingCookieImports: {},
    profiles: [],
    enabledExtensionIdsByProfileId: {},
    pinnedExtensionIdsByProfileId: {}
  }
}

function isPendingBrowserCookieImport(entry: unknown): entry is PendingBrowserCookieImport {
  return (
    typeof entry === 'string' ||
    (typeof entry === 'object' &&
      entry !== null &&
      'format' in entry &&
      typeof entry.format === 'string' &&
      'path' in entry &&
      typeof entry.path === 'string')
  )
}

function parseBrowserSessionMeta(
  raw: string,
  defaultPartition: string,
  strict = false,
  revision?: string
): BrowserSessionSnapshot {
  const data = JSON.parse(raw)
  // A malformed profile list is not proof that its profiles were deleted.
  const profilesRead =
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    (data.profiles === undefined || Array.isArray(data.profiles))
  let valid =
    profilesRead &&
    (data.pendingCookieImports === undefined ||
      (data.pendingCookieImports !== null &&
        typeof data.pendingCookieImports === 'object' &&
        !Array.isArray(data.pendingCookieImports)))
  if (strict && !valid) {
    throw new Error('browser_session_meta_invalid')
  }
  const legacyPendingCookieDbPath =
    typeof data?.pendingCookieDbPath === 'string' ? data.pendingCookieDbPath : null
  const pendingCookieImports: Record<string, PendingBrowserCookieImport> = {}
  if (data && typeof data.pendingCookieImports === 'object' && data.pendingCookieImports) {
    for (const [partition, entry] of Object.entries(data.pendingCookieImports)) {
      if (isPendingBrowserCookieImport(entry)) {
        pendingCookieImports[partition] = entry
      } else if (strict) {
        throw new Error('browser_session_pending_import_invalid')
      } else {
        valid = false
      }
    }
  }
  if (legacyPendingCookieDbPath && !pendingCookieImports[defaultPartition]) {
    pendingCookieImports[defaultPartition] = legacyPendingCookieDbPath
  }
  const defaultProfileId =
    typeof data?.defaultProfileId === 'string' && data.defaultProfileId.length > 0
      ? data.defaultProfileId
      : null
  const meta: BrowserSessionMeta = {
    defaultSource: data?.defaultSource ?? null,
    defaultProfileId,
    pendingCookieDbPath: legacyPendingCookieDbPath,
    pendingCookieImports,
    profiles: Array.isArray(data?.profiles) ? data.profiles : [],
    enabledExtensionIdsByProfileId: parseEnabledExtensionIds(data?.enabledExtensionIdsByProfileId),
    pinnedExtensionIdsByProfileId: parseEnabledExtensionIds(data?.pinnedExtensionIdsByProfileId)
  }
  return { meta, profilesRead, revision: valid ? revision : undefined }
}

async function metadataRevision(path: string): Promise<string> {
  try {
    const file = await stat(path, { bigint: true })
    return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`
  } catch (error) {
    if (!isFileMissing(error)) {
      throw error
    }
    return 'missing'
  }
}

export async function readBrowserSessionSnapshot(
  path: string,
  defaultPartition: string,
  purpose: 'startup' | 'cookie-cleanup' | 'profile-choice'
): Promise<BrowserSessionSnapshot> {
  const previous = extensionIdsByPath.get(path)
  let snapshot: BrowserSessionSnapshot
  try {
    const revision = await metadataRevision(path)
    if (revision === 'missing' && purpose === 'profile-choice') {
      return { meta: emptyBrowserSessionMeta(), profilesRead: false, revision }
    }
    snapshot = parseBrowserSessionMeta(
      await readFile(path, 'utf8'),
      defaultPartition,
      purpose === 'profile-choice',
      revision
    )
  } catch (error) {
    snapshot = { meta: emptyBrowserSessionMeta(), profilesRead: false }
    // A lock or a corrupt file should still allow a later read to recover the extension lists.
    if (purpose === 'profile-choice') {
      throw error
    }
    if (!isFileMissing(error)) {
      return snapshot
    }
  }
  // A synchronous edit during startup has already published newer lists.
  if (purpose === 'startup' && extensionIdsByPath.get(path) === previous) {
    cacheExtensionIds(path, snapshot.meta)
  }
  return snapshot
}

const snapshotWrites = new Map<string, Promise<void>>()
const publishingSnapshots = new Map<string, string>()

// Re-read only on conflict, and never write through a malformed or unreadable snapshot.
export async function updateBrowserSessionSnapshot(
  path: string,
  defaultPartition: string,
  snapshot: BrowserSessionSnapshot | undefined,
  update: (
    current: BrowserSessionMeta
  ) =>
    | Pick<BrowserSessionMeta, 'pendingCookieImports' | 'pendingCookieDbPath'>
    | Pick<BrowserSessionMeta, 'defaultProfileId'>
    | null
): Promise<void> {
  await runKeyedSerializedOperation(snapshotWrites, path, async () => {
    const purpose = snapshot ? 'cookie-cleanup' : 'profile-choice'
    let current = snapshot ?? (await readBrowserSessionSnapshot(path, defaultPartition, purpose))
    for (let attempt = 0; ; attempt++) {
      if (!current.revision && snapshot) {
        return
      }
      const patch = update(current.meta)
      if (!patch || !current.revision) {
        return
      }
      const next = { ...current.meta, ...patch }
      const temp = durableWriteTempPath(path)
      try {
        const published = await writeFileDurableIfCurrent(
          temp,
          path,
          JSON.stringify(next),
          async () => {
            publishingSnapshots.set(path, temp)
            return (await metadataRevision(path)) === current.revision
          }
        )
        if (published) {
          return
        }
      } catch (error) {
        if (!isFileMissing(error)) {
          throw error
        }
      } finally {
        publishingSnapshots.delete(path)
      }
      if (attempt >= 2) {
        throw new Error('browser_session_meta_changed')
      }
      current = await readBrowserSessionSnapshot(path, defaultPartition, purpose)
    }
  })
}

// Resolve the path inside the load error boundary. With `strict: true`, non-ENOENT I/O errors throw instead of looking empty.
export function loadBrowserSessionMeta(
  resolveMetadataPath: () => string,
  defaultPartition: string,
  options?: { strict?: boolean }
): BrowserSessionMeta {
  let path: string | null = null
  try {
    path = resolveMetadataPath()
    const raw = readFileSync(path, 'utf-8')
    const { meta } = parseBrowserSessionMeta(raw, defaultPartition, options?.strict)
    cacheExtensionIds(path, meta)
    return meta
  } catch (error) {
    if (options?.strict && (path === null || !isFileMissing(error))) {
      throw error
    }
    return emptyBrowserSessionMeta()
  }
}

export function getCachedBrowserExtensionIds(
  metadataPath: string,
  profileId: string,
  list: keyof BrowserExtensionIdLists
): string[] | null {
  const byProfileId = extensionIdsByPath.get(metadataPath)?.[list]
  return byProfileId ? [...(byProfileId[profileId] ?? [])] : null
}

// Write to a temporary file so an interrupted write leaves the existing metadata intact.
// Never merge updates onto defaults when reading the existing file fails with a transient I/O error.
export function persistBrowserSessionMeta(
  resolveMetadataPath: () => string,
  defaultPartition: string,
  updates: BrowserSessionMetaUpdate,
  options?: { strict?: boolean }
): void {
  try {
    const path = resolveMetadataPath()
    // Either the async rename already won and we read its result, or it can no longer replace our write.
    const publishing = publishingSnapshots.get(path)
    if (publishing) {
      rmSync(publishing, { force: true })
    }
    const existing = loadBrowserSessionMeta(() => path, defaultPartition, { strict: true })
    const patch = typeof updates === 'function' ? updates(existing) : updates
    const nextMeta: BrowserSessionMeta = { ...existing, ...patch }
    const tmpPath = `${path}.tmp`
    writeFileSync(tmpPath, JSON.stringify(nextMeta))
    renameSync(tmpPath, path)
    // Keep the in-memory cache warm after the atomic rename so batch updates avoid re-reading disk.
    cacheExtensionIds(path, nextMeta)
  } catch (error) {
    if (options?.strict) {
      throw error
    }
  }
}

export function forgetPendingBrowserCookieImport(
  meta: BrowserSessionMeta,
  partition: string,
  defaultPartition: string
): Partial<BrowserSessionMeta> {
  const pendingCookieImports = { ...meta.pendingCookieImports }
  delete pendingCookieImports[partition]
  const defaultPendingImport = pendingCookieImports[defaultPartition]
  return {
    pendingCookieImports,
    pendingCookieDbPath: typeof defaultPendingImport === 'string' ? defaultPendingImport : null
  }
}

/** Meta updates that forget a deleted profile: its staged cookie import and its enabled extensions. */
export function forgetBrowserSessionProfileMeta(
  meta: BrowserSessionMeta,
  profile: Pick<BrowserSessionProfile, 'id' | 'partition'>,
  defaultPartition: string
): Partial<BrowserSessionMeta> {
  const enabledExtensionIdsByProfileId = { ...meta.enabledExtensionIdsByProfileId }
  delete enabledExtensionIdsByProfileId[profile.id]
  const pinnedExtensionIdsByProfileId = { ...meta.pinnedExtensionIdsByProfileId }
  delete pinnedExtensionIdsByProfileId[profile.id]
  return {
    profiles: meta.profiles.filter((entry) => entry?.id !== profile.id),
    ...(meta.defaultProfileId === profile.id ? { defaultProfileId: 'default' } : {}),
    ...forgetPendingBrowserCookieImport(meta, profile.partition, defaultPartition),
    enabledExtensionIdsByProfileId,
    pinnedExtensionIdsByProfileId
  }
}
