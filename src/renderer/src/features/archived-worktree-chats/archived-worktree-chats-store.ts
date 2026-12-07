import { create } from 'zustand'
import {
  sortArchivedWorktreeChatEntries,
  upsertArchivedWorktreeChatEntries
} from '../../../../shared/archived-worktree-chats/archived-worktree-chat-serialization'
import type { ArchivedWorktreeChatEntry } from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'

const EXPANDED_GROUPS_STORAGE_KEY = 'orca.archived-worktree-chats.expanded.v1'

function loadExpandedGroups(): Record<string, boolean> {
  if (typeof window === 'undefined') {
    return {}
  }
  try {
    const raw = window.localStorage.getItem(EXPANDED_GROUPS_STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const result: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (value === true) {
        result[key] = true
      }
    }
    return result
  } catch {
    return {}
  }
}

function saveExpandedGroups(expanded: Record<string, boolean>): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(EXPANDED_GROUPS_STORAGE_KEY, JSON.stringify(expanded))
  } catch {
    // Ignore storage quota or private-mode failures for purely visual collapse state.
  }
}

function getArchivedWorktreeChatsBridge() {
  return typeof window !== 'undefined' ? window.api?.archivedWorktreeChats : undefined
}

let hydratePromise: Promise<void> | null = null
let pendingSaveTimer: ReturnType<typeof setTimeout> | null = null
let saveQueue: Promise<void> = Promise.resolve()

function schedulePersist(getEntries: () => ArchivedWorktreeChatEntry[]): void {
  const bridge = getArchivedWorktreeChatsBridge()
  if (!bridge) {
    return
  }
  if (pendingSaveTimer !== null) {
    clearTimeout(pendingSaveTimer)
  }
  pendingSaveTimer = setTimeout(() => {
    pendingSaveTimer = null
    const snapshot = getEntries()
    saveQueue = saveQueue
      .then(async () => {
        await bridge.save(snapshot)
      })
      .catch((error: unknown) => {
        console.warn('[archived-worktree-chats] failed to persist entries:', error)
      })
  }, 80)
}

export type ArchivedWorktreeChatsState = {
  entries: ArchivedWorktreeChatEntry[]
  hydrated: boolean
  expandedGroupKeys: Record<string, boolean>
  previewEntryId: string | null
  hydrate: () => Promise<void>
  upsertEntries: (incoming: readonly ArchivedWorktreeChatEntry[]) => void
  removeEntry: (id: string) => void
  markResumed: (id: string, timestamp?: number) => void
  toggleGroupExpanded: (groupKey: string) => void
  openPreview: (id: string) => void
  closePreview: () => void
  resetForTests: () => void
}

export const useArchivedWorktreeChatsStore = create<ArchivedWorktreeChatsState>((set, get) => ({
  entries: [],
  hydrated: false,
  expandedGroupKeys: loadExpandedGroups(),
  previewEntryId: null,

  hydrate: async () => {
    if (get().hydrated) {
      return
    }
    if (hydratePromise) {
      return hydratePromise
    }
    const bridge = getArchivedWorktreeChatsBridge()
    if (!bridge) {
      set({ hydrated: true })
      return
    }
    hydratePromise = bridge
      .load()
      .then((snapshot) => {
        set((state) => ({
          // Merge with any entries captured before initial disk load settled.
          entries: upsertArchivedWorktreeChatEntries(snapshot.entries, state.entries),
          hydrated: true
        }))
      })
      .catch((error: unknown) => {
        console.warn('[archived-worktree-chats] failed to load archived chats:', error)
        set({ hydrated: true })
      })
      .finally(() => {
        hydratePromise = null
      })
    return hydratePromise
  },

  upsertEntries: (incoming) => {
    if (incoming.length === 0) {
      return
    }
    set((state) => ({
      entries: upsertArchivedWorktreeChatEntries(state.entries, incoming)
    }))
    schedulePersist(() => get().entries)
  },

  removeEntry: (id) => {
    set((state) => {
      const next = state.entries.filter((entry) => entry.id !== id)
      if (next.length === state.entries.length) {
        return state
      }
      return {
        entries: next,
        previewEntryId: state.previewEntryId === id ? null : state.previewEntryId
      }
    })
    schedulePersist(() => get().entries)
  },

  markResumed: (id, timestamp = Date.now()) => {
    set((state) => {
      let changed = false
      const next = state.entries.map((entry) => {
        if (entry.id !== id) {
          return entry
        }
        changed = true
        return { ...entry, lastResumedAt: timestamp }
      })
      return changed ? { entries: sortArchivedWorktreeChatEntries(next) } : state
    })
    schedulePersist(() => get().entries)
  },

  toggleGroupExpanded: (groupKey) => {
    set((state) => {
      const next = { ...state.expandedGroupKeys }
      if (next[groupKey]) {
        delete next[groupKey]
      } else {
        next[groupKey] = true
      }
      saveExpandedGroups(next)
      return { expandedGroupKeys: next }
    })
  },

  openPreview: (id) => set({ previewEntryId: id }),

  closePreview: () => set({ previewEntryId: null }),

  resetForTests: () => {
    if (pendingSaveTimer !== null) {
      clearTimeout(pendingSaveTimer)
      pendingSaveTimer = null
    }
    hydratePromise = null
    set({
      entries: [],
      hydrated: false,
      expandedGroupKeys: {},
      previewEntryId: null
    })
  }
}))
