import type { OrphanedMarkdownDraftsScope } from './orphaned-markdown-drafts-scope'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  discardMarkdownTabDraft,
  getDocumentEditDraftSnapshot,
  hasActiveDocumentEditDraft,
  loadDocumentEditDraft,
  loadOrphanedWorkspaceMarkdownDrafts,
  markdownTabDraftKey,
  releaseDocumentEditDraft,
  type DocumentEditDraft,
  type MarkdownDraftIndexEntry,
  type PersistedMarkdownDraft
} from '../../drafts/document-edit-draft-rows'
import { loadWorkspaceMarkdownDraftIndex } from '../../drafts/markdown-draft-index'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { mobileSessionTabsEqual } from '../../terminal/session/inventory/mobile-terminal-records'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import {
  liveHostTabIds,
  mergeDiscoveredOrphanedDrafts,
  orphanedMarkdownDraftTabs,
  persistedDraftsEqual,
  removeMarkdownDocFromScope,
  removeOrphanedTabFromScope,
  selectFirstOrphanedTab
} from './orphaned-markdown-draft-tabs'

const RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const
const EMPTY_IDS: ReadonlySet<string> = new Set()
const EMPTY_DRAFTS: readonly PersistedMarkdownDraft[] = []
type Ctrl = { startRev: number; gen: number; timer: ReturnType<typeof setTimeout> | null }

/** Discovers, tracks, and discards orphaned Markdown draft tabs across live renames and app restarts. */
export function useOrphanedMarkdownDrafts(scope: OrphanedMarkdownDraftsScope) {
  const executionHost = useWorkspaceExecutionHost()
  const draftScope = useMemo(
    () => ({ hostId: scope.route.hostId, executionHost, worktreeId: scope.route.worktreeId }),
    [executionHost, scope.route.hostId, scope.route.worktreeId]
  )
  const scopeRef = useRef(scope)
  useLayoutEffect(() => {
    scopeRef.current = scope
  })

  const orphanedIdsRef = useRef<ReadonlySet<string>>(EMPTY_IDS)
  const persistedRef = useRef<readonly PersistedMarkdownDraft[]>(EMPTY_DRAFTS)
  const [state, setState] = useState({ scope: draftScope, ids: EMPTY_IDS, drafts: EMPTY_DRAFTS })
  const orphanedMarkdownTabIds = state.scope === draftScope ? state.ids : EMPTY_IDS
  const persistedOrphanedDrafts = state.scope === draftScope ? state.drafts : EMPTY_DRAFTS
  const indexedRef = useRef<readonly MarkdownDraftIndexEntry[] | null>(null)
  const setsRef = useRef({
    loading: new Set<string>(),
    blocked: new Set<string>(),
    discarded: new Set<string>()
  })
  const ctrlRef = useRef<Ctrl>({ startRev: 0, gen: 0, timer: null })

  const syncPersisted = useCallback(
    (next: readonly PersistedMarkdownDraft[]) => {
      if (!persistedDraftsEqual(persistedRef.current, next)) {
        persistedRef.current = next
        setState({ scope: draftScope, ids: orphanedIdsRef.current, drafts: next })
      }
    },
    [draftScope]
  )

  const scheduleRetry = useCallback((gen: number, attempt: number, run: () => void) => {
    const delay = RETRY_DELAYS_MS[attempt]
    if (delay !== undefined) {
      clearTimeout(ctrlRef.current.timer ?? undefined)
      ctrlRef.current.timer = setTimeout(() => {
        ctrlRef.current.timer = null
        if (ctrlRef.current.gen === gen) {
          run()
        }
      }, delay)
    }
  }, [])

  const syncOrphanedIds = useCallback(
    (nextIds: ReadonlySet<string>) => {
      const prev = orphanedIdsRef.current
      if (prev.size !== nextIds.size || ![...prev].every((id) => nextIds.has(id))) {
        orphanedIdsRef.current = nextIds
        setState({ scope: draftScope, ids: nextIds, drafts: persistedRef.current })
      }
    },
    [draftScope]
  )

  const computeOrphanedTabs = useCallback(
    (
      baseTabs: readonly MobileSessionTab[],
      currentTabs: readonly MobileSessionTab[],
      persisted: readonly PersistedMarkdownDraft[]
    ) => {
      const tabs = orphanedMarkdownDraftTabs(
        baseTabs,
        currentTabs,
        scopeRef.current.documents.markdownDocsRef.current,
        scopeRef.current.tabState.activeSessionTabIdRef.current,
        {
          hasActiveDraft: (id) => hasActiveDocumentEditDraft(markdownTabDraftKey(draftScope, id)),
          persistedDrafts: persisted
        }
      )
      syncOrphanedIds(new Set(tabs.map((tab) => tab.id)))
      return tabs
    },
    [draftScope, syncOrphanedIds]
  )

  const applyLoaded = useCallback(
    (
      loaded: readonly PersistedMarkdownDraft[],
      checkedMissing: readonly MarkdownDraftIndexEntry[]
    ) => {
      const s = scopeRef.current
      const hasSnapshot =
        s.tabState.appliedSessionTabsRevisionRef.current > ctrlRef.current.startRev
      const liveTabs = hasSnapshot ? s.tabState.sessionTabsRef.current : []
      const baseTabs = liveTabs.filter((t) => !orphanedIdsRef.current.has(t.id))
      const filtered = mergeDiscoveredOrphanedDrafts({
        existing: persistedRef.current,
        loaded,
        checkedTabIds: new Set(checkedMissing.map((e) => e.tabId)),
        presentTabIds: new Set(baseTabs.map((t) => t.id)),
        discardedTabIds: setsRef.current.discarded
      })
      const empty = new Set(checkedMissing.map((e) => e.tabId))
      loaded.forEach((d) => empty.delete(d.tabId))
      if (indexedRef.current && empty.size > 0) {
        indexedRef.current = indexedRef.current.filter((e) => !empty.has(e.tabId))
      }
      syncPersisted(filtered)
      if (!hasSnapshot) {
        return
      }
      const orphanedTabs = computeOrphanedTabs(baseTabs, liveTabs, filtered)
      const nextTabs = orphanedTabs.length > 0 ? [...orphanedTabs, ...baseTabs] : baseTabs
      if (!mobileSessionTabsEqual(liveTabs, nextTabs)) {
        s.tabState.sessionTabsRef.current = nextTabs
        s.tabState.setSessionTabs(nextTabs)
      }
      selectFirstOrphanedTab(s, baseTabs, orphanedTabs)
    },
    [computeOrphanedTabs, syncPersisted]
  )

  const loadMissingEntries = useCallback(
    async (
      entries: readonly MarkdownDraftIndexEntry[],
      gen: number,
      attempt = 0,
      knownOpenIds?: readonly string[],
      includeInMemory = false
    ) => {
      const { loading, blocked, discarded } = setsRef.current
      const openIds =
        knownOpenIds ??
        liveHostTabIds(scopeRef.current, ctrlRef.current.startRev, orphanedIdsRef.current, true)
      const openSet = new Set(openIds)
      const missing: MarkdownDraftIndexEntry[] = []
      for (const e of entries) {
        if (openSet.has(e.tabId) || discarded.has(e.tabId)) {
          blocked.delete(e.tabId)
        } else if (!loading.has(e.tabId)) {
          missing.push(e)
        }
      }
      if (missing.length === 0 && !includeInMemory) {
        applyLoaded([], [])
        return
      }
      missing.forEach((e) => loading.add(e.tabId))
      const loaded = await loadOrphanedWorkspaceMarkdownDrafts(draftScope, openIds, missing).catch(
        () => undefined
      )
      if (ctrlRef.current.gen !== gen) {
        return
      }
      missing.forEach((e) => loading.delete(e.tabId))
      if (loaded !== undefined) {
        missing.forEach((e) => blocked.delete(e.tabId))
        applyLoaded(loaded, missing)
        return
      }
      if (includeInMemory && missing.length > 0) {
        void loadMissingEntries([], gen, 0, undefined, true)
      }
      missing.forEach((e) => blocked.delete(e.tabId))
      if (RETRY_DELAYS_MS[attempt] !== undefined) {
        const liveOpen = new Set(
          liveHostTabIds(scopeRef.current, ctrlRef.current.startRev, orphanedIdsRef.current)
        )
        const indexedIds = new Set(indexedRef.current?.map((e) => e.tabId) ?? [])
        for (const e of missing) {
          if (!liveOpen.has(e.tabId) && !discarded.has(e.tabId) && indexedIds.has(e.tabId)) {
            blocked.add(e.tabId)
          }
        }
        if (blocked.size > 0) {
          scheduleRetry(gen, attempt, () => {
            const toRetry = indexedRef.current?.filter((e) => blocked.has(e.tabId)) ?? []
            void loadMissingEntries(toRetry, gen, attempt + 1)
          })
        }
      }
    },
    [applyLoaded, draftScope, scheduleRetry]
  )

  useLayoutEffect(() => {
    const c = ctrlRef.current
    c.startRev = scopeRef.current.tabState.appliedSessionTabsRevisionRef.current
    c.gen += 1
    indexedRef.current = null
    persistedRef.current = EMPTY_DRAFTS
    orphanedIdsRef.current = EMPTY_IDS
    Object.values(setsRef.current).forEach((set) => set.clear())
    clearTimeout(c.timer ?? undefined)
    c.timer = null
  }, [draftScope])

  useEffect(() => {
    const gen = ++ctrlRef.current.gen
    const discover = async (attempt: number) => {
      const entries = await loadWorkspaceMarkdownDraftIndex(draftScope).catch(() => undefined)
      if (ctrlRef.current.gen !== gen) {
        return
      }
      if (entries === undefined) {
        scheduleRetry(gen, attempt, () => void discover(attempt + 1))
        return
      }
      indexedRef.current = entries
      void loadMissingEntries(entries, gen, 0, undefined, true)
    }
    void discover(0)
    return () => {
      ctrlRef.current.gen += 1
      clearTimeout(ctrlRef.current.timer ?? undefined)
      ctrlRef.current.timer = null
    }
  }, [draftScope, loadMissingEntries, scheduleRetry])

  const mergeOrphanedMarkdownTabs = useCallback(
    (hostTabs: readonly MobileSessionTab[], currentTabs: readonly MobileSessionTab[]) => {
      const { loading, blocked, discarded } = setsRef.current
      const present = new Set(hostTabs.map((t) => t.id))
      present.forEach((id) => {
        discarded.delete(id)
        blocked.delete(id)
      })
      const remaining = persistedRef.current.filter((d) => !present.has(d.tabId))
      syncPersisted(remaining)
      const persistedIds = new Set(remaining.map((d) => d.tabId))
      const newlyMissing = (indexedRef.current ?? []).filter(
        (e) =>
          !present.has(e.tabId) &&
          !persistedIds.has(e.tabId) &&
          !discarded.has(e.tabId) &&
          !blocked.has(e.tabId) &&
          !loading.has(e.tabId)
      )
      if (newlyMissing.length > 0) {
        const openMd = hostTabs.filter((t) => t.type === 'markdown').map((t) => t.id)
        void loadMissingEntries(newlyMissing, ctrlRef.current.gen, 0, openMd)
      }
      return computeOrphanedTabs(hostTabs, currentTabs, remaining)
    },
    [computeOrphanedTabs, loadMissingEntries, syncPersisted]
  )

  const forgetIndexedMarkdownDraft = useCallback((tabId: string) => {
    setsRef.current.blocked.delete(tabId)
    indexedRef.current = indexedRef.current?.filter((e) => e.tabId !== tabId) ?? null
  }, [])

  /** Whether an open note has words kept from before a relaunch; undefined until the index is read. */
  const keepsMarkdownDraft = useCallback(
    (tabId: string): boolean | undefined =>
      hasActiveDocumentEditDraft(markdownTabDraftKey(draftScope, tabId)) ||
      indexedRef.current?.some((e) => e.tabId === tabId),
    [draftScope]
  )

  const readKeptMarkdownDraft = useCallback(
    async (tab: Extract<MobileSessionTab, { type: 'markdown' }>) => {
      const key = markdownTabDraftKey(draftScope, tab.id)
      const { id: tabId, title, relativePath, filePath } = tab
      const location = { scope: draftScope, tabId, title, relativePath, filePath }
      const draft = await loadDocumentEditDraft(key, location).catch(() => undefined)
      releaseDocumentEditDraft(key)
      return draft
    },
    [draftScope]
  )

  const discardOrphanedMarkdownDraft = useCallback(
    async (
      tabId: string,
      expected?: Pick<DocumentEditDraft, 'content' | 'baseHash' | 'savedAt'>
    ): Promise<boolean> => {
      const gen = ctrlRef.current.gen
      const doc = scopeRef.current.documents.markdownDocsRef.current.get(tabId)
      const live =
        !expected && doc?.status === 'ready' && doc.isDirty ? doc.localContent : undefined
      if (!(await discardMarkdownTabDraft(draftScope, tabId, expected, live).catch(() => false))) {
        return false
      }
      if (ctrlRef.current.gen !== gen) {
        return true
      }
      const older = getDocumentEditDraftSnapshot(markdownTabDraftKey(draftScope, tabId))
      if (older) {
        // The tab stays for the older draft; its live text was the draft just discarded.
        removeMarkdownDocFromScope(scopeRef.current, tabId)
        persistedRef.current = persistedRef.current.map((d) =>
          d.tabId === tabId ? { ...d, older: undefined, ...older } : d
        )
        setState({ scope: draftScope, ids: orphanedIdsRef.current, drafts: persistedRef.current })
        return true
      }
      const wasOrphaned = orphanedIdsRef.current.has(tabId)
      const { sessionTabsRef } = scopeRef.current.tabState
      if (wasOrphaned || !sessionTabsRef.current.some((t) => t.id === tabId)) {
        setsRef.current.discarded.add(tabId)
      }
      forgetIndexedMarkdownDraft(tabId)
      syncPersisted(persistedRef.current.filter((d) => d.tabId !== tabId))
      if (wasOrphaned) {
        syncOrphanedIds(new Set([...orphanedIdsRef.current].filter((id) => id !== tabId)))
        removeOrphanedTabFromScope(scopeRef.current, tabId)
      }
      return true
    },
    [draftScope, forgetIndexedMarkdownDraft, syncOrphanedIds, syncPersisted]
  )

  return {
    orphanedMarkdownTabIds,
    orphanedMarkdownTabIdsRef: orphanedIdsRef,
    persistedOrphanedDrafts,
    mergeOrphanedMarkdownTabs,
    discardOrphanedMarkdownDraft,
    keepsMarkdownDraft,
    readKeptMarkdownDraft,
    forgetIndexedMarkdownDraft
  }
}
