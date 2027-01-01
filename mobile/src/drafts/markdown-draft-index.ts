import * as z from 'zod'
import { decodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { readPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  fitsDeviceStore,
  pageDraftRowBackend,
  splitDraftRowKey,
  workspaceDraftRowKey,
  type DurableDraftRowBackend,
  type WorkspaceDraftScope
} from './durable-draft-rows'

const singleEditDraftSchema = z.object({
  content: z.string(),
  baseHash: z.string(),
  savedAt: z.number()
})
type SingleEditDraft = z.infer<typeof singleEditDraftSchema>

/**
 * Unsaved edits to a file or Markdown tab, with the hash of the host's version they were made against.
 * `older` is the draft that was still on offer when these edits were typed; only that one is kept.
 */
export type DocumentEditDraft = SingleEditDraft & { older?: SingleEditDraft }

export const documentEditDraftSchema = singleEditDraftSchema.extend({
  older: singleEditDraftSchema.optional().catch(undefined)
})

export const withOlderEditDraft = (
  { content, baseHash, savedAt }: DocumentEditDraft,
  older: DocumentEditDraft | null
): DocumentEditDraft => ({
  content,
  baseHash,
  savedAt,
  ...(older ? { older: withOlderEditDraft(older, null) } : {})
})

/** What to store of a draft past the store's cap: the newest edits alone, else the older draft, else nothing. */
export function shrinkDocumentEditDraft(value: unknown): DocumentEditDraft | null {
  const parsed = documentEditDraftSchema.safeParse(value)
  if (!parsed.success || !parsed.data.older) {
    return null
  }
  const newest = withOlderEditDraft(parsed.data, null)
  return fitsDeviceStore(newest) ? newest : parsed.data.older
}

const entrySchema = z.object({
  tabId: z.string(),
  title: z.string().default(''),
  relativePath: z.string(),
  filePath: z.string().default(''),
  refreshedAt: z.number().default(0)
})
const parseIndexEntries = (value: unknown): MarkdownDraftIndexEntry[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const entry = entrySchema.safeParse(item)
        return entry.success ? [entry.data] : []
      })
    : []

export type MarkdownDraftIndexEntry = z.infer<typeof entrySchema>
export type MarkdownDraftLocation = Omit<MarkdownDraftIndexEntry, 'refreshedAt'> & {
  scope: WorkspaceDraftScope
}
export type PersistedMarkdownDraft = MarkdownDraftIndexEntry & DocumentEditDraft

// Coalesce repeated index refreshes during active typing bursts while keeping index TTL close to its drafts.
const MARKDOWN_DRAFT_INDEX_REFRESH_MS = 60 * 1000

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

export async function serializeByKey<T>(
  pending: Map<string, Promise<unknown>>,
  key: string,
  op: () => Promise<T>
): Promise<T> {
  const tail = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(op)
  pending.set(key, tail)
  try {
    return await tail
  } finally {
    if (pending.get(key) === tail) {
      pending.delete(key)
    }
  }
}

const withWorkspaceIndex = <T>(
  key: string,
  op: (index: DurableDraftRowBackend) => Promise<T>
): Promise<T> => serializeByKey(pendingByWorkspace, key, () => op(pageDraftRowBackend(key)))

/** Returns the index entry's stored `refreshedAt` on success, or `null` if the read/write failed. */
function registerMarkdownDraftLocation(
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
    const nextEntry: MarkdownDraftIndexEntry = {
      tabId: location.tabId,
      title: location.title || existing?.title || '',
      relativePath: location.relativePath || existing?.relativePath || '',
      filePath: location.filePath || existing?.filePath || '',
      refreshedAt: now
    }
    if (
      existing &&
      metaKeyOf(existing) === metaKeyOf(nextEntry) &&
      (!options?.refresh || now - existing.refreshedAt < MARKDOWN_DRAFT_INDEX_REFRESH_MS)
    ) {
      return existing.refreshedAt
    }
    entries[at === -1 ? entries.length : at] = nextEntry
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
  const seen = new Set(openTabIds)
  const missing = [...baseEntries, ...(options?.inMemoryEntries?.() ?? [])].filter((e) => {
    if (seen.has(e.tabId)) {
      return false
    }
    seen.add(e.tabId)
    return true
  })
  if (missing.length === 0) {
    return []
  }
  const staleTabIds: string[] = []
  const drafts: PersistedMarkdownDraft[] = []
  let fromMemory: MarkdownDraftIndexEntry[] = missing
  let batch: MarkdownDraftIndexEntry[] = []
  while (batch.length > 0 || fromMemory.length > 0) {
    if (batch.length > 0) {
      const store = readPageDeviceStore(scope.hostId)
      if (!store?.available()) {
        return undefined
      }
      const read = await store.read(
        'draft',
        batch.map((entry) => splitDraftRowKey(markdownTabDraftKey(scope, entry.tabId)).storeKey)
      )
      if (read.status !== 'ok') {
        return undefined
      }
      batch.forEach((entry, index) => {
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
        const parsed = decoded != null ? documentEditDraftSchema.safeParse(decoded) : null
        if (parsed?.success) {
          drafts.push({ ...entry, ...parsed.data })
        } else if (!options?.hasActiveInMemory?.(entry.tabId)) {
          staleTabIds.push(entry.tabId)
        }
      })
      batch = []
    }
    const remaining: { entry: MarkdownDraftIndexEntry; draft: DocumentEditDraft }[] = []
    for (const entry of fromMemory) {
      const inMemory = options?.readInMemory?.(entry.tabId) ?? null
      if (inMemory) {
        remaining.push({ entry, draft: inMemory })
      } else if (!options?.isClearedInMemory?.(entry.tabId)) {
        batch.push(entry)
      }
    }
    if (batch.length > 0) {
      fromMemory = remaining.map(({ entry }) => entry)
    } else {
      for (const { entry, draft } of remaining) {
        drafts.push({ ...entry, ...draft })
      }
      fromMemory = []
    }
  }
  const toPrune = staleTabIds.filter((tabId) => !options?.hasActiveInMemory?.(tabId))
  if (toPrune.length > 0) {
    void pruneMarkdownDraftIndex(scope, toPrune).catch(() => false)
  }
  return drafts
    .flatMap((draft) => {
      const inMemory = options?.readInMemory?.(draft.tabId) ?? null
      if (inMemory) {
        return [{ ...draft, ...inMemory }]
      }
      return options?.isClearedInMemory?.(draft.tabId) ? [] : [draft]
    })
    .sort((a, b) => b.savedAt - a.savedAt)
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

const metaKeyOf = (loc: Pick<MarkdownDraftLocation, 'title' | 'relativePath' | 'filePath'>) =>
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
    followOtherPages: draft.followOtherPages,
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
      const older = documentEditDraftSchema.safeParse(value).data?.older
      // A row keeps whichever of its two drafts fits alone, so one that fits keeps the entry.
      const stored =
        value !== null &&
        ((older !== undefined && fitsDeviceStore(older)) ||
          fitsDeviceStore(shrinkDocumentEditDraft(value) ?? value))
      if (!stored) {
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
