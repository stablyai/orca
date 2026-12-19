import * as z from 'zod'
import { decodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { readPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  fitsDeviceStore,
  pageDraftRowBackend,
  workspaceDraftRowKey,
  type DurableDraftRowBackend,
  type WorkspaceDraftScope
} from './durable-draft-rows'

/** Unsaved edits to a file or Markdown tab, with the hash of the host's version they were made against. */
export type DocumentEditDraft = { content: string; baseHash: string; savedAt: number }

export const documentEditDraftSchema = z.object({
  content: z.string(),
  baseHash: z.string(),
  savedAt: z.number()
})

const entrySchema = z.object({
  tabId: z.string(),
  title: z.string().default(''),
  relativePath: z.string(),
  filePath: z.string().default(''),
  refreshedAt: z.number().default(0)
})
const rawIndexSchema = z.array(z.unknown())

function parseIndexEntries(value: unknown): MarkdownDraftIndexEntry[] {
  const parsed = rawIndexSchema.safeParse(value)
  if (!parsed.success) {
    return []
  }
  const valid: MarkdownDraftIndexEntry[] = []
  for (const item of parsed.data) {
    const entry = entrySchema.safeParse(item)
    if (entry.success) {
      valid.push(entry.data)
    }
  }
  return valid
}

export type MarkdownDraftIndexEntry = z.infer<typeof entrySchema>
export type MarkdownDraftLocation = Omit<MarkdownDraftIndexEntry, 'refreshedAt'> & {
  scope: WorkspaceDraftScope
}
export type PersistedMarkdownDraft = MarkdownDraftIndexEntry & DocumentEditDraft

// Coalesce repeated index refreshes during active typing bursts while keeping index TTL close to its drafts.
export const MARKDOWN_DRAFT_INDEX_REFRESH_MS = 60 * 1000

export const sameWorkspaceDraftScope = (a: WorkspaceDraftScope, b: WorkspaceDraftScope): boolean =>
  a.hostId === b.hostId && a.worktreeId === b.worktreeId && a.executionHost === b.executionHost

export const sameDocumentEditDraft = (
  a: Pick<DocumentEditDraft, 'content' | 'baseHash' | 'savedAt'>,
  b: Pick<DocumentEditDraft, 'content' | 'baseHash' | 'savedAt'>
): boolean => a.savedAt === b.savedAt && a.baseHash === b.baseHash && a.content === b.content

export const markdownTabDraftKey = (scope: WorkspaceDraftScope, tabId: string): string =>
  workspaceDraftRowKey('markdownTab', scope, tabId)

export const markdownDraftIndexKey = (scope: WorkspaceDraftScope): string =>
  workspaceDraftRowKey('markdownTabIndex', scope, '')

// Serialize index read-modify-writes per workspace so concurrent tab saves or clears never clobber one another.
const pendingByWorkspace = new Map<string, Promise<unknown>>()

async function withWorkspaceIndex<T>(
  key: string,
  op: (index: DurableDraftRowBackend) => Promise<T>
): Promise<T> {
  const tail = (pendingByWorkspace.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => op(pageDraftRowBackend(key)))
  pendingByWorkspace.set(key, tail)
  try {
    return await tail
  } finally {
    if (pendingByWorkspace.get(key) === tail) {
      pendingByWorkspace.delete(key)
    }
  }
}

/** Returns the index entry's stored `refreshedAt` on success, or `null` if the read/write failed. */
export function registerMarkdownDraftLocation(
  location: MarkdownDraftLocation,
  options?: { refresh?: boolean }
): Promise<number | null> {
  return withWorkspaceIndex(markdownDraftIndexKey(location.scope), async (backend) => {
    const result = await backend.read()
    if (!result.ok) {
      return null
    }
    const entries = parseIndexEntries(result.value)
    const at = entries.findIndex((entry) => entry.tabId === location.tabId)
    const now = Date.now()
    const existing = at === -1 ? undefined : entries[at]
    // Never overwrite known metadata with empty strings from a clear-only caller.
    const title = location.title || existing?.title || ''
    const relativePath = location.relativePath || existing?.relativePath || ''
    const filePath = location.filePath || existing?.filePath || ''
    const sameMeta =
      existing !== undefined &&
      existing.title === title &&
      existing.relativePath === relativePath &&
      existing.filePath === filePath
    if (
      sameMeta &&
      (!options?.refresh || now - existing.refreshedAt < MARKDOWN_DRAFT_INDEX_REFRESH_MS)
    ) {
      return existing.refreshedAt
    }
    const nextEntry: MarkdownDraftIndexEntry = {
      tabId: location.tabId,
      title,
      relativePath,
      filePath,
      refreshedAt: now
    }
    if (at === -1) {
      entries.push(nextEntry)
    } else {
      entries[at] = nextEntry
    }
    return (await backend.write(entries)) ? now : null
  })
}

export function pruneMarkdownDraftIndex(
  scope: WorkspaceDraftScope,
  tabIds: readonly string[]
): Promise<boolean> {
  if (tabIds.length === 0) {
    return Promise.resolve(true)
  }
  const removing = new Set(tabIds)
  return withWorkspaceIndex(markdownDraftIndexKey(scope), async (backend) => {
    const result = await backend.read()
    if (!result.ok) {
      return false
    }
    const entries = parseIndexEntries(result.value)
    const remaining = entries.filter((entry) => !removing.has(entry.tabId))
    return remaining.length === entries.length
      ? true
      : backend.write(remaining.length > 0 ? remaining : null)
  })
}

export async function loadWorkspaceMarkdownDraftIndex(
  scope: WorkspaceDraftScope
): Promise<MarkdownDraftIndexEntry[] | undefined> {
  const key = markdownDraftIndexKey(scope)
  await pendingByWorkspace.get(key)?.catch(() => undefined)
  const result = await pageDraftRowBackend(key).read()
  return result.ok ? parseIndexEntries(result.value) : undefined
}

export async function loadOrphanedMarkdownDrafts(
  scope: WorkspaceDraftScope,
  openTabIds: readonly string[],
  options?: {
    entries?: readonly MarkdownDraftIndexEntry[]
    inMemoryEntries?: () => MarkdownDraftIndexEntry[]
    readInMemory?: (tabId: string) => DocumentEditDraft | null
    hasActiveInMemory?: (tabId: string) => boolean
    isClearedInMemory?: (tabId: string) => boolean
  }
): Promise<PersistedMarkdownDraft[] | undefined> {
  const baseEntries = options?.entries ?? (await loadWorkspaceMarkdownDraftIndex(scope))
  if (baseEntries === undefined) {
    return undefined
  }
  const extraEntries = options?.inMemoryEntries?.() ?? []
  let entries: readonly MarkdownDraftIndexEntry[] = baseEntries
  if (extraEntries.length > 0) {
    const seen = new Set(baseEntries.map((entry) => entry.tabId))
    const merged = [...baseEntries]
    for (const entry of extraEntries) {
      if (!seen.has(entry.tabId)) {
        seen.add(entry.tabId)
        merged.push(entry)
      }
    }
    entries = merged
  }
  const open = new Set(openTabIds)
  const missing = entries.filter((entry) => !open.has(entry.tabId))
  if (missing.length === 0) {
    return []
  }
  const staleTabIds: string[] = []
  const drafts: PersistedMarkdownDraft[] = []
  const toRead: MarkdownDraftIndexEntry[] = []
  for (const entry of missing) {
    const inMemory = options?.readInMemory?.(entry.tabId) ?? null
    if (inMemory) {
      drafts.push({ ...entry, ...inMemory })
    } else if (!options?.isClearedInMemory?.(entry.tabId)) {
      toRead.push(entry)
    }
  }
  if (toRead.length > 0) {
    const store = readPageDeviceStore()
    if (!store?.available()) {
      return undefined
    }
    const keys = toRead.map((entry) => markdownTabDraftKey(scope, entry.tabId))
    const read = await store.read('draft', keys)
    if (read.status !== 'ok') {
      return undefined
    }
    toRead.forEach((entry, index) => {
      const inMemory = options?.readInMemory?.(entry.tabId) ?? null
      if (inMemory) {
        drafts.push({ ...entry, ...inMemory })
        return
      }
      if (options?.isClearedInMemory?.(entry.tabId)) {
        return
      }
      const raw = read.values[index] ?? null
      const decoded = raw === null ? null : decodeDeviceStoreValue(raw)
      const parsed =
        decoded !== null && decoded !== undefined
          ? documentEditDraftSchema.safeParse(decoded)
          : null
      if (parsed?.success) {
        drafts.push({ ...entry, ...parsed.data })
      } else if (!options?.hasActiveInMemory?.(entry.tabId)) {
        staleTabIds.push(entry.tabId)
      }
    })
  }
  if (staleTabIds.length > 0) {
    void pruneMarkdownDraftIndex(scope, staleTabIds).catch(() => false)
  }
  return drafts.sort((a, b) => b.savedAt - a.savedAt)
}

export type MarkdownIndexedSlot = {
  draft: DocumentEditDraft | null
  markdown?: MarkdownDraftLocation
  indexTarget?: { scope: WorkspaceDraftScope; tabId: string }
  indexedMeta: string | null
  indexedAt: number | null
  indexSeq: number
  backend?: DurableDraftRowBackend
}

const metaKeyOf = (loc: MarkdownDraftLocation) =>
  `${loc.title}\0${loc.relativePath}\0${loc.filePath}`

function enrollIndex(slot: MarkdownIndexedSlot, md: MarkdownDraftLocation, refresh: boolean): void {
  const meta = metaKeyOf(md)
  const seq = ++slot.indexSeq
  if (refresh) {
    slot.indexedMeta = meta
    slot.indexedAt = Date.now()
  }
  void registerMarkdownDraftLocation(md, refresh ? { refresh: true } : undefined)
    .catch(() => null)
    .then((refreshedAt) => {
      if (slot.indexSeq !== seq) {
        return
      }
      if (refreshedAt !== null && slot.draft !== null) {
        slot.indexedMeta = meta
        slot.indexedAt = refreshedAt
      } else if (refresh && refreshedAt === null) {
        slot.indexedMeta = null
        slot.indexedAt = null
      }
    })
}

export function wrapMarkdownDraftBackend(
  slot: MarkdownIndexedSlot,
  draft: DurableDraftRowBackend
): DurableDraftRowBackend {
  slot.backend = draft
  return {
    async read() {
      const result = await draft.read()
      if (result.ok && slot.markdown && documentEditDraftSchema.safeParse(result.value).success) {
        enrollIndex(slot, slot.markdown, false)
      }
      return result
    },
    async write(value) {
      if (!(await draft.write(value))) {
        return false
      }
      const md = slot.markdown
      const target = md ?? slot.indexTarget
      if (!target) {
        return true
      }
      if (value === null || !fitsDeviceStore(value)) {
        slot.indexSeq += 1
        slot.indexedMeta = null
        slot.indexedAt = null
        void pruneMarkdownDraftIndex(target.scope, [target.tabId]).catch(() => false)
        return true
      }
      if (
        md &&
        (slot.indexedMeta !== metaKeyOf(md) ||
          slot.indexedAt === null ||
          Date.now() - slot.indexedAt >= MARKDOWN_DRAFT_INDEX_REFRESH_MS)
      ) {
        enrollIndex(slot, md, true)
      }
      return true
    }
  }
}

export function resetMarkdownDraftIndexForTests(): void {
  pendingByWorkspace.clear()
}
