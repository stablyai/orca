import { useDeferredValue, useMemo, useRef, useState } from 'react'
import type { ExplicitPaletteSelection } from '../selection/palette-enter-action'
import type { PaletteSettingsState } from './palette-settings-load'
import type { WorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { prepareCmdJMiddleQuery } from '@/components/cmd-j/palette-results'
import { EMPTY_PALETTE_FILTER, type PaletteFilterState } from '@/components/cmd-j/palette-filter'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { parseCmdJTaskSourceUrl } from '@/lib/workspace/search/worktrees/worktree-palette-task-url-match'
import { isTaskIntegrationVisible } from '../../../../../shared/work-items/task-providers'
import { getWorktreePaletteCreateActionState } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import type { CmdJActiveGroupSnapshot } from '@/components/cmd-j/quick-action-context'
import type { WorkspaceVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export function useWorktreeJumpPaletteLocalState({
  createLookupGuard
}: {
  createLookupGuard: WorktreePaletteRequestGuard
}) {
  const openSession = useAppStoreFields(['activeModal', 'modalData'], (state) =>
    state.activeModal === 'worktree-palette' ? state.modalData : null
  )
  const seededQuery = typeof openSession?.query === 'string' ? openSession.query : ''
  const [query, setQuery] = useState(seededQuery)
  const [settingsState, setSettingsState] = useState<PaletteSettingsState>('loading')
  // 'bots' while the @ scope is on; the @ itself is never part of the query.
  const [scope, setScope] = useState<'all' | 'bots'>('all')
  // What the other sections last searched, held while scoped so their work stays memoized.
  const [scopeHeldQuery, setScopeHeldQuery] = useState('')
  const scoped = scope === 'bots'
  const liveQueryRef = useRef(query)
  // Keyboard handlers must see the current query before effects flush.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  liveQueryRef.current = query
  // Showing only bots, a link is searched as a bot name; the recovery row hands it back.
  const parsedTaskSourceUrl = useMemo(
    () => (scoped ? null : parseCmdJTaskSourceUrl(query)),
    [query, scoped]
  )
  const sourceVisible = useAppStoreKey(
    'settings',
    (settings) =>
      !parsedTaskSourceUrl || isTaskIntegrationVisible(settings, parsedTaskSourceUrl.provider)
  )
  const taskSourceUrl = sourceVisible ? parsedTaskSourceUrl : null
  const includesSettings = useMemo(
    () => !scoped && !taskSourceUrl && prepareCmdJMiddleQuery(query) !== null,
    [query, scoped, taskSourceUrl]
  )
  const search = useMemo(() => ({ openSession, query }), [openSession, query])
  const deferredSearch = useDeferredValue(search)
  const [urgentSearch, setUrgentSearch] = useState<typeof search>()
  // Keep new sessions, clearing, bot scope and task links immediate. Settings eligibility stays live.
  const deferredQuery =
    urgentSearch !== search &&
    deferredSearch.openSession === openSession &&
    !scoped &&
    !taskSourceUrl &&
    query.trim()
      ? deferredSearch.query
      : query
  const paletteSearchQuery = deferredQuery.trim()
  const deferredCreateAction = useMemo(
    () => getWorktreePaletteCreateActionState({ query: deferredQuery }),
    [deferredQuery]
  )
  const createWorktreeName = taskSourceUrl ? query.trim() : deferredCreateAction.createWorktreeName
  const showCreateAction =
    !scoped && sourceVisible && (deferredCreateAction.showCreateAction || taskSourceUrl !== null)
  const [selectedItemId, setSelectedItemId] = useState('')
  const latestQueryRef = useRef('')
  const autoSelectedItemIdRef = useRef<string | null>(null)
  const explicitSelectionRef = useRef<ExplicitPaletteSelection | null>(null)
  const [filterSelection, setFilter] = useState<PaletteFilterState>(EMPTY_PALETTE_FILTER)
  const [dialogElement, setDialogElement] = useState<HTMLElement | null>(null)
  const previousWorktreeIdRef = useRef<string | null>(null)
  const previousActiveTabTypeRef = useRef<WorkspaceVisibleTabType>('terminal')
  const previousBrowserPageIdRef = useRef<string | null>(null)
  const previousBrowserFocusTargetRef = useRef<'webview' | 'address-bar'>('webview')
  const previousFocusElementRef = useRef<HTMLElement | null>(null)
  const activeGroupSnapshotRef = useRef<CmdJActiveGroupSnapshot | null>(null)
  const skipRestoreFocusRef = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fallbackFocusOuterFrameRef = useRef<number | null>(null)
  const fallbackFocusInnerFrameRef = useRef<number | null>(null)
  const preserveCreateLookupOnCloseRef = useRef(false)
  const [expandedSectionCaps, setExpandedSectionCaps] = useState<Record<string, number>>({})

  // Reset expansion and seed each open before the palette paints.
  const [opening, setOpening] = useState({ session: openSession, key: 0 })
  if (opening.session !== openSession) {
    setOpening({ session: openSession, key: openSession ? opening.key + 1 : opening.key })
    if (openSession) {
      if (!Array.isArray(settingsState)) {
        setSettingsState('loading')
      }
      setExpandedSectionCaps({})
      setQuery(seededQuery)
      setSelectedItemId('')
      setFilter(EMPTY_PALETTE_FILTER)
      setScope('all')
      setScopeHeldQuery('')
    }
  }
  return {
    openSession,
    openingKey: opening.key,
    settingsState,
    setSettingsState,
    includesSettings,
    showingRecents: !scoped && !query.trim() && !paletteSearchQuery,
    query,
    setQuery,
    scope,
    setScope,
    scopeHeldQuery,
    setScopeHeldQuery,
    deferredQuery,
    revealSearchNow: () => setUrgentSearch(search),
    liveQueryRef,
    taskSourceUrl,
    paletteSearchQuery,
    createWorktreeName,
    showCreateAction,
    selectedItemId,
    setSelectedItemId,
    latestQueryRef,
    autoSelectedItemIdRef,
    explicitSelectionRef,
    filterSelection,
    setFilter,
    dialogElement,
    setDialogElement,
    previousWorktreeIdRef,
    previousActiveTabTypeRef,
    previousBrowserPageIdRef,
    previousBrowserFocusTargetRef,
    previousFocusElementRef,
    activeGroupSnapshotRef,
    skipRestoreFocusRef,
    listRef,
    inputRef,
    fallbackFocusOuterFrameRef,
    fallbackFocusInnerFrameRef,
    createLookupGuard,
    preserveCreateLookupOnCloseRef,
    expandedSectionCaps,
    setExpandedSectionCaps
  }
}

export type WorktreeJumpPaletteLocalState = ReturnType<typeof useWorktreeJumpPaletteLocalState>
