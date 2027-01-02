import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useListedDomainParserReady } from '@/components/tab-bar/create-entry/tab-create-entry-url-classification'
import {
  ORCA_BROWSER_FOCUS_REQUEST_EVENT,
  queueBrowserFocusRequest
} from '@/lib/browser/navigation/browser-focus'
import { captureCmdJActiveGroupSnapshot } from '@/components/cmd-j/quick-action-context'
import {
  returnsToFieldOutsideBrowser,
  usePaletteFallbackFocus
} from '@/components/cmd-j/palette-focus-restore-target'
import {
  CREATE_WORKTREE_ITEM_ID,
  getNextWorktreePaletteSelection
} from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { getCmdJOpeningFocus } from '@/lib/workspace/search/palette/cmd-j-open-session'
import { useAppStore } from '@/store/index'
import { CREATE_WORKSPACE_QUICK_ACTION_ITEM_ID } from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteListEntries } from '../results/use-worktree-jump-palette-list-entries'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteOpenTabs } from '../tabs/use-worktree-jump-palette-open-tabs'
import type { WorktreeJumpPaletteRecentTabs } from '../tabs/use-worktree-jump-palette-recent-tabs'
import type { WorktreeJumpPaletteQuickActions } from '../workspaces/use-worktree-jump-palette-quick-actions'
import type { WorktreeJumpPaletteSections } from '../results/use-worktree-jump-palette-sections'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteWorktrees } from '../workspaces/use-worktree-jump-palette-worktrees'

type WorktreeJumpPaletteSelectionLifecycleInput = WorktreeJumpPaletteStoreState &
  WorktreeJumpPaletteLocalState &
  WorktreeJumpPaletteOpenTabs &
  Pick<WorktreeJumpPaletteRecentTabs, 'recentTabsReady'> &
  WorktreeJumpPaletteQuickActions &
  WorktreeJumpPaletteSections &
  WorktreeJumpPaletteListEntries &
  WorktreeJumpPaletteWorktrees

export function useWorktreeJumpPaletteSelectionLifecycle({
  visibleWorktreesForState,
  hasQuery,
  searchScopeWorktrees,
  browserPageEntries,
  simulatorTabEntries,
  workspaceTabEntries,
  otherWindowOverview,
  scope,
  showingRecents,
  recentTabsReady,
  middleItems,
  visible,
  openSession,
  dialogElement,
  recordFeatureInteraction,
  createLookupGuard,
  activeGroupSnapshotRef,
  activeWorktreeId,
  previousWorktreeIdRef,
  activeTabType,
  previousActiveTabTypeRef,
  browserTabsByWorktree,
  activeBrowserTabId,
  previousBrowserPageIdRef,
  previousBrowserFocusTargetRef,
  previousFocusElementRef,
  skipRestoreFocusRef,
  latestQueryRef,
  liveQueryRef,
  query,
  setQuery,
  setSelectedItemId,
  setExpandedSectionCaps,
  explicitSelectionRef,
  taskSourceUrl,
  inputRef,
  listRef,
  preserveCreateLookupOnCloseRef,
  selectedItemId,
  selectionItemIds,
  defaultSelectionItemId,
  showCreateAction,
  deferredQuery,
  resultsReady,
  settingsStatus,
  prefetchCreateWorkspaceBaseForComposer,
  fallbackFocusOuterFrameRef,
  fallbackFocusInnerFrameRef,
  closeModal
}: WorktreeJumpPaletteSelectionLifecycleInput) {
  const hasAnyWorktrees = visibleWorktreesForState.length > 0
  const hasAnySearchableWorktrees = hasQuery ? searchScopeWorktrees.length > 0 : hasAnyWorktrees
  const hasAnyOpenTabs =
    browserPageEntries.length > 0 ||
    simulatorTabEntries.length > 0 ||
    workspaceTabEntries.length > 0
  const hasAnyMiddleResults = middleItems.length > 0
  const previousSession = useRef<typeof openSession>(null)
  useLayoutEffect(() => {
    if (openSession && previousSession.current !== openSession) {
      recordFeatureInteraction('cmd-j')
      createLookupGuard.invalidate()
      const appState = useAppStore.getState()
      activeGroupSnapshotRef.current = captureCmdJActiveGroupSnapshot(appState, activeWorktreeId)
      const focused = getCmdJOpeningFocus(openSession)
      // A batched reopen can leave focus inside the same dialog.
      if (!dialogElement?.contains(focused)) {
        previousWorktreeIdRef.current = activeWorktreeId
        previousActiveTabTypeRef.current = activeTabType
        previousBrowserPageIdRef.current =
          activeWorktreeId && activeTabType === 'browser'
            ? ((browserTabsByWorktree[activeWorktreeId] ?? []).find(
                (workspace) => workspace.id === activeBrowserTabId
              )?.activePageId ?? null)
            : null
        previousBrowserFocusTargetRef.current = focused?.closest(
          '[data-orca-browser-address-bar="true"]'
        )
          ? 'address-bar'
          : 'webview'
        previousFocusElementRef.current =
          focused instanceof HTMLElement && focused !== document.body ? focused : null
      }
      skipRestoreFocusRef.current = false
      latestQueryRef.current = liveQueryRef.current
    }
    if (!openSession && previousSession.current) {
      setExpandedSectionCaps({})
      if (preserveCreateLookupOnCloseRef.current) {
        preserveCreateLookupOnCloseRef.current = false
      } else {
        createLookupGuard.invalidate()
      }
      activeGroupSnapshotRef.current = null
    }
    previousSession.current = openSession
  }, [
    activeBrowserTabId,
    activeGroupSnapshotRef,
    activeTabType,
    activeWorktreeId,
    browserTabsByWorktree,
    createLookupGuard,
    dialogElement,
    latestQueryRef,
    liveQueryRef,
    preserveCreateLookupOnCloseRef,
    previousActiveTabTypeRef,
    previousBrowserFocusTargetRef,
    previousBrowserPageIdRef,
    previousFocusElementRef,
    previousWorktreeIdRef,
    recordFeatureInteraction,
    setExpandedSectionCaps,
    skipRestoreFocusRef,
    openSession
  ])
  // Before paint, so a reopen never flashes the list where it was left.
  useLayoutEffect(() => {
    if (openSession) {
      explicitSelectionRef.current = null
      listRef.current?.scrollTo(0, 0)
      inputRef.current?.focus()
    }
  }, [inputRef, listRef, openSession, explicitSelectionRef])
  const includesTabs = scope === 'all' && taskSourceUrl === null
  const tabsReady =
    !includesTabs || (showingRecents ? recentTabsReady : otherWindowOverview !== null)
  const explicit = explicitSelectionRef.current?.itemId === selectedItemId
  const implicitCreate = selectedItemId === CREATE_WORKTREE_ITEM_ID && !explicit && !taskSourceUrl
  const availableItemId = getNextWorktreePaletteSelection({
    currentSelectedItemId: implicitCreate ? '' : selectedItemId,
    queryChanged: false,
    selectableItemIds: selectionItemIds,
    defaultSelectableItemId: defaultSelectionItemId,
    showCreateAction,
    autoSelectCreateAction: taskSourceUrl !== null
  })
  const missingExplicitItemId =
    !tabsReady && explicit && selectedItemId !== availableItemId ? selectedItemId : null
  const commandSelectedItemId = missingExplicitItemId ?? availableItemId
  useLayoutEffect(() => {
    const choice = explicitSelectionRef.current
    if (tabsReady && choice && choice.itemId !== commandSelectedItemId) {
      explicitSelectionRef.current = null
      setSelectedItemId((current) => (current === choice.itemId ? '' : current))
    }
  }, [commandSelectedItemId, explicitSelectionRef, setSelectedItemId, tabsReady])
  const listedDomainParserStatus = useListedDomainParserReady()
  const settingsReady = !!deferredQuery.trim() && settingsStatus === 'ready'
  const firstEnabledId = defaultSelectionItemId ?? selectionItemIds[0]
  // Late cmdk callbacks can restore stale cursors as results and host capabilities arrive.
  // The empty query clears instead: a re-run mount effect (StrictMode) would commit the head before recent tabs load.
  useLayoutEffect(() => {
    if (explicitSelectionRef.current?.query === deferredQuery) {
      return
    }
    if (!deferredQuery.trim()) {
      setSelectedItemId('')
      return
    }
    setSelectedItemId(
      getNextWorktreePaletteSelection({
        currentSelectedItemId: '',
        queryChanged: true,
        selectableItemIds: selectionItemIds,
        defaultSelectableItemId: defaultSelectionItemId,
        showCreateAction,
        autoSelectCreateAction: taskSourceUrl !== null
      })
    )
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reset only on query, readiness, or default changes.
  }, [
    deferredQuery,
    firstEnabledId,
    listedDomainParserStatus,
    openSession,
    resultsReady,
    settingsReady,
    tabsReady
  ])
  useEffect(() => {
    const isCreateWorkspaceHighlighted =
      commandSelectedItemId === CREATE_WORKTREE_ITEM_ID ||
      commandSelectedItemId === CREATE_WORKSPACE_QUICK_ACTION_ITEM_ID
    if (!visible || !isCreateWorkspaceHighlighted) {
      return
    }
    prefetchCreateWorkspaceBaseForComposer()
  }, [commandSelectedItemId, prefetchCreateWorkspaceBaseForComposer, visible])
  function selectExplicitly(itemId: string): void {
    explicitSelectionRef.current = itemId ? { query, itemId } : null
    setSelectedItemId(itemId)
  }
  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      latestQueryRef.current = nextQuery
      explicitSelectionRef.current = null
      setQuery(nextQuery)
      setSelectedItemId('')
      setExpandedSectionCaps({})
      listRef.current?.scrollTo(0, 0)
    },
    [
      latestQueryRef,
      listRef,
      explicitSelectionRef,
      setExpandedSectionCaps,
      setQuery,
      setSelectedItemId
    ]
  )
  const focusFallbackSurface = usePaletteFallbackFocus(
    fallbackFocusOuterFrameRef,
    fallbackFocusInnerFrameRef
  )
  const requestBrowserFocus = useCallback(
    (detail: { pageId: string; target: 'webview' | 'address-bar' }) => {
      queueBrowserFocusRequest(detail)
      window.dispatchEvent(new CustomEvent(ORCA_BROWSER_FOCUS_REQUEST_EVENT, { detail }))
    },
    []
  )
  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        return
      }
      closeModal()
      if (skipRestoreFocusRef.current) {
        return
      }
      if (
        previousActiveTabTypeRef.current === 'browser' &&
        previousBrowserPageIdRef.current &&
        !returnsToFieldOutsideBrowser(
          previousBrowserFocusTargetRef.current,
          previousFocusElementRef.current
        )
      ) {
        requestBrowserFocus({
          pageId: previousBrowserPageIdRef.current,
          target: previousBrowserFocusTargetRef.current
        })
        return
      }
      if (previousWorktreeIdRef.current) {
        focusFallbackSurface(previousFocusElementRef.current)
      }
    },
    [
      closeModal,
      focusFallbackSurface,
      previousActiveTabTypeRef,
      previousBrowserFocusTargetRef,
      previousBrowserPageIdRef,
      previousFocusElementRef,
      previousWorktreeIdRef,
      requestBrowserFocus,
      skipRestoreFocusRef
    ]
  )
  return {
    hasAnyWorktrees,
    hasAnySearchableWorktrees,
    hasAnyOpenTabs,
    hasAnyMiddleResults,
    tabsReady,
    missingExplicitItemId,
    commandSelectedItemId,
    selectExplicitly,
    handleQueryChange,
    focusFallbackSurface,
    requestBrowserFocus,
    handleOpenChange
  }
}

export type WorktreeJumpPaletteSelectionLifecycle = ReturnType<
  typeof useWorktreeJumpPaletteSelectionLifecycle
>
