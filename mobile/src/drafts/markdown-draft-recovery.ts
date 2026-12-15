import * as z from 'zod'
import {
  pageDraftRowBackend,
  workspaceDraftRowKey,
  type DurableDraftRowBackend,
  type WorkspaceDraftScope
} from './durable-draft-rows'

const entrySchema = z.object({ tabId: z.string(), path: z.string() })
const indexSchema = z.array(entrySchema)
export const documentEditDraftSchema = z.object({
  content: z.string(),
  baseHash: z.string(),
  savedAt: z.number()
})

export type MarkdownDraftLocation = z.infer<typeof entrySchema> & { scope: WorkspaceDraftScope }
export type RecoveredMarkdownDraft = z.infer<typeof entrySchema> &
  z.infer<typeof documentEditDraftSchema>

export function markdownTabDraftKey(scope: WorkspaceDraftScope, tabId: string): string {
  return workspaceDraftRowKey('markdownTab', scope, tabId)
}

function indexKey(scope: WorkspaceDraftScope): string {
  return workspaceDraftRowKey('markdownTabIndex', scope, '')
}

// The shell deduplicates workspace routes. Serialize the index read-modify-write across all notes on that page.
const pendingByWorkspace = new Map<string, Promise<boolean>>()

async function withWorkspaceIndex(
  key: string,
  operation: (index: DurableDraftRowBackend) => Promise<boolean>
): Promise<boolean> {
  const previous = pendingByWorkspace.get(key)
  const tail = (previous ?? Promise.resolve(true))
    .catch(() => false)
    .then(() => operation(pageDraftRowBackend(key)))
  pendingByWorkspace.set(key, tail)
  try {
    return await tail
  } finally {
    if (pendingByWorkspace.get(key) === tail) {
      pendingByWorkspace.delete(key)
    }
  }
}

async function updateIndex(
  backend: DurableDraftRowBackend,
  location: MarkdownDraftLocation,
  keep: boolean
): Promise<boolean> {
  const result = await backend.read()
  if (!result.ok) {
    return false
  }
  const entries = indexSchema.safeParse(result.value).data ?? []
  const at = entries.findIndex((entry) => entry.tabId === location.tabId)
  if (keep) {
    if (entries[at]?.path === location.path) {
      return true
    }
    const entry = { tabId: location.tabId, path: location.path }
    if (at === -1) {
      entries.push(entry)
    } else {
      entries[at] = entry
    }
  } else if (at === -1) {
    return true
  } else {
    entries.splice(at, 1)
  }
  return backend.write(entries.length ? entries : null)
}

export function markdownRecoveryBackend(
  location: MarkdownDraftLocation,
  draft: DurableDraftRowBackend
): DurableDraftRowBackend {
  const workspaceKey = indexKey(location.scope)
  let indexed = false
  async function register() {
    if (!indexed) {
      indexed = await withWorkspaceIndex(workspaceKey, (index) =>
        updateIndex(index, location, true)
      ).catch(() => false)
    }
  }
  return {
    async read() {
      const result = await draft.read()
      if (result.ok && documentEditDraftSchema.safeParse(result.value).success) {
        // Enroll older drafts when their original tab is opened on a newer build.
        await register()
      }
      return result
    },
    async write(value) {
      if (value === null) {
        if (!(await draft.write(null))) {
          return false
        }
        indexed = false
        await withWorkspaceIndex(workspaceKey, (index) =>
          updateIndex(index, location, false)
        ).catch(() => false)
        return true
      }
      // Index first: a crash can leave a pointer without a draft, which discovery ignores.
      await register()
      // Keep ordinary tab recovery available even when its index write fails.
      return (await draft.write(value)) && indexed
    }
  }
}

export async function loadMissingMarkdownDrafts(
  scope: WorkspaceDraftScope,
  openTabIds: readonly string[]
): Promise<RecoveredMarkdownDraft[] | undefined> {
  const workspaceKey = indexKey(scope)
  await pendingByWorkspace.get(workspaceKey)?.catch(() => false)
  const result = await pageDraftRowBackend(workspaceKey).read()
  if (!result.ok) {
    return undefined
  }
  const open = new Set(openTabIds)
  const entries = indexSchema.safeParse(result.value).data ?? []
  // Load the missing drafts in the device store's existing bounded request lane.
  const drafts = await Promise.all(
    entries
      .filter(({ tabId }) => !open.has(tabId))
      .map(async (entry) => {
        const result = await pageDraftRowBackend(markdownTabDraftKey(scope, entry.tabId)).read()
        const draft = result.ok ? documentEditDraftSchema.safeParse(result.value).data : undefined
        return draft ? { ...entry, ...draft } : null
      })
  )
  return drafts.filter((draft) => draft !== null).sort((a, b) => b.savedAt - a.savedAt)
}
