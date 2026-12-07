import type { KeyboardEvent, RefObject, UIEvent } from 'react'
import { useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, PanelLeftClose } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import {
  useSettingsSetupGuideProgress,
  type SettingsSetupGuideProgress
} from '../setup-guide/settings-setup-guide-progress'

import { useTranslate } from '@/i18n/use-translate'
import { resolveLeftSidebarStyleVariables } from '@/app-shell/appearance/left-sidebar-appearance'
import { useAppStore } from '@/store/index'
import {
  rankSettingsSearchResults,
  SETTINGS_SEARCH_RESULT_LIMIT,
  type SettingsSearchResult
} from './settings-search-results'
import { SettingsSearchField, SettingsSearchResultsList } from './SettingsSidebarSearch'
import { useSettingsNavDrawer } from '../page/settings-nav-drawer-context'
import type { SettingsActionAuthority } from '../page/settings-view-model'
import { SettingsSidebarNavList, type NavGroup } from './SettingsSidebarNavList'
import { SettingsSetupGuideNavRow } from './SettingsSetupGuideNavRow'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'
import type { SettingsProjectTreeNode } from './settings-project-tree'
import type { SettingsProjectHostSelection } from './settings-project-list'
import { useSettingsProjectGroupCollapse } from './SettingsProjectGroupNav'

type SettingsSidebarProps = {
  activeSectionId: string
  activeCheckout?: ProjectHostSetup
  revealRequestTick?: number
  settings: GlobalSettings | null
  generalGroups: NavGroup[]
  repoSections: SettingsProjectNavSection[]
  projectTree: readonly SettingsProjectTreeNode[]
  searchCandidates: readonly SettingsSearchResult[]
  searchInputRef?: RefObject<HTMLInputElement | null>
  searchAutoFocus?: boolean
  setupGuideProgress?: SettingsSetupGuideProgress
  onBack: () => void
  onSelectSection: (
    sectionId: string,
    checkout?: SettingsProjectHostSelection,
    authority?: SettingsActionAuthority
  ) => Promise<boolean>
  onOpenSearchResult: (
    result: SettingsSearchResult,
    authority?: SettingsActionAuthority
  ) => Promise<boolean>
}

export function SettingsSidebar({
  activeSectionId,
  activeCheckout,
  revealRequestTick = 0,
  settings,
  generalGroups,
  repoSections,
  projectTree,
  searchCandidates,
  searchInputRef,
  searchAutoFocus = false,
  setupGuideProgress: setupGuideProgressProp,
  onBack,
  onSelectSection,
  onOpenSearchResult
}: SettingsSidebarProps): React.JSX.Element {
  const t = useTranslate()
  const drawer = useSettingsNavDrawer()
  const { setCloseButtonNode } = drawer
  const { compact } = drawer
  // Compact picks ask without side effects, re-check their token, then close and navigate together.
  const runPick = (navigate: (authority?: SettingsActionAuthority) => Promise<boolean>): void => {
    if (!compact) {
      void navigate()
      return
    }
    const token = drawer.beginAction()
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null
    void navigate({
      isCurrent: () => drawer.isCurrent(token),
      onAccepted: () => drawer.closeDrawer('pick', { owner: token }),
      onTokenRetired: (listener) => drawer.onTokenRetired(token, listener)
    }).then((accepted) => {
      if (accepted) {
        drawer.requestFocus(drawer.pickChain(), { token, ready: 'drawerClosed' })
        return
      }
      // Cancel keeps the drawer: once the prompt has released focus, it returns to the invoking row.
      if (drawer.isCurrent(token)) {
        drawer.requestFocus(
          [
            () => (invoker ? { element: invoker } : null),
            () => {
              const search = searchInputRef?.current
              return search ? { element: search } : null
            }
          ],
          { token, ready: 'drawerOpen' }
        )
      }
    })
  }
  const selectSection = (sectionId: string, checkout?: SettingsProjectHostSelection): void =>
    runPick((authority) => onSelectSection(sectionId, checkout, authority))
  const searchQuery = useAppStore((state) => state.settingsSearchInputQuery)
  const setSearchQuery = useAppStore((state) => state.setSettingsSearchQuery)
  const listboxId = useId()
  // Ranking follows the deferred query so a large catalog never blocks typing.
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const rankedResults = useMemo(
    () => rankSettingsSearchResults(deferredSearchQuery, searchCandidates),
    [searchCandidates, deferredSearchQuery]
  )
  const searchResults = rankedResults.slice(0, SETTINGS_SEARCH_RESULT_LIMIT)
  const hiddenResultCount = rankedResults.length - searchResults.length
  const isSearching = searchQuery.trim() !== ''
  // The first result is highlighted until the user moves or picks, so Enter opens it.
  const [selectedResultKey, setSelectedResultKey] = useState<string | null>(null)
  const [isListScrolled, setIsListScrolled] = useState(false)
  const navRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) {
      return
    }
    if (compact && searchQuery.trim() !== '') {
      nav.scrollTop = 0
    }
    const scroller = compact ? nav : nav.querySelector('[data-settings-drawer-list]')
    setIsListScrolled((scroller?.scrollTop ?? 0) > 0)
  }, [compact, searchQuery])
  const handleListScroll = (event: UIEvent<HTMLElement>): void => {
    const scrolled = event.currentTarget.scrollTop > 0
    if (scrolled !== isListScrolled) {
      setIsListScrolled(scrolled)
    }
  }
  const selectedResultIndex = Math.max(
    0,
    searchResults.findIndex((result) => result.key === selectedResultKey)
  )
  const selectedResult = isSearching ? searchResults[selectedResultIndex] : undefined
  const repoSectionById = useMemo(
    () => new Map(repoSections.map((section) => [section.id, section] as const)),
    [repoSections]
  )
  const groupTitleById = useMemo(
    () => new Map(generalGroups.map((group) => [group.id, group.title] as const)),
    [generalGroups]
  )
  const { collapsedGroupIds, toggleGroup, revealSection } = useSettingsProjectGroupCollapse(
    projectTree,
    activeSectionId,
    revealRequestTick
  )
  const getOptionId = (index: number): string => `${listboxId}-option-${index}`

  const pickResult = (result: SettingsSearchResult): void => {
    setSelectedResultKey(result.key)
    revealSection(result.section.id)
    runPick((authority) => onOpenSearchResult(result, authority))
  }
  const changeSearchQuery = (query: string): void => {
    setSearchQuery(query)
    setSelectedResultKey(null)
  }
  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) {
      return
    }
    if (event.key === 'Escape' && searchQuery !== '') {
      // Keep the page-level Escape from closing Settings while clearing search.
      event.preventDefault()
      changeSearchQuery('')
      return
    }
    if (!selectedResult) {
      return
    }
    const count = searchResults.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const nextIndex = (selectedResultIndex + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
      setSelectedResultKey(searchResults[nextIndex].key)
      document.getElementById(getOptionId(nextIndex))?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      pickResult(selectedResult)
    }
  }
  const liveSetupGuideProgress = useSettingsSetupGuideProgress(setupGuideProgressProp === undefined)
  const setupGuideProgress = setupGuideProgressProp ?? liveSetupGuideProgress
  const leftSidebarStyle = useMemo(() => resolveLeftSidebarStyleVariables(settings), [settings])
  const setupActive = activeSectionId === 'setup-guide'
  // Hiding the app-sidebar prompt must not remove Settings’ stable checklist entry.
  const showSetupGuideTopRow =
    setupGuideProgress.ready && setupGuideProgress.doneCount < setupGuideProgress.total
  const showOnboardingHairline = !compact && !isSearching && showSetupGuideTopRow && isListScrolled
  const showSearchHairline = isListScrolled && !showOnboardingHairline
  const resolvedActiveCheckout =
    activeCheckout ?? repoSectionById.get(activeSectionId)?.activeCheckout
  return (
    <aside
      data-settings-sidebar=""
      className="flex w-[280px] shrink-0 flex-col border-r border-worktree-sidebar-border bg-worktree-sidebar"
      style={leftSidebarStyle}
      data-compact={compact ? '' : undefined}
      data-open={drawer.open ? '' : undefined}
      // Closed compact drawer: off-canvas and out of Tab order; the open one leaves the rail live.
      inert={(compact && !drawer.open) || undefined}
    >
      <nav
        ref={navRef}
        id={drawer.drawerId || undefined}
        onScroll={handleListScroll}
        aria-label={t('settings.navigation.sections', 'Settings sections')}
        className="flex min-h-0 flex-1 flex-col"
      >
        {/* Wide: display contents, so the Back and search boxes lay out as before. Compact: the sticky head. */}
        <div data-settings-drawer-head="" className="contents bg-worktree-sidebar">
          {compact ? (
            <Button
              ref={setCloseButtonNode}
              variant="ghost"
              size="icon-sm"
              data-settings-drawer-close=""
              aria-label={t('settings.navigation.hide', 'Hide settings navigation')}
              onClick={() => drawer.closeDrawer('close')}
            >
              <PanelLeftClose className="size-4" />
            </Button>
          ) : null}
          {/* Same 48px height as SettingsHeader so both bottom borders meet in one line. */}
          <div
            data-settings-drawer-back=""
            className="box-border flex h-12 shrink-0 items-center px-3"
          >
            <SettingsBackButton onBack={onBack} />
          </div>

          <SettingsSearchField
            searchInputRef={searchInputRef}
            searchAutoFocus={searchAutoFocus && !compact}
            query={searchQuery}
            listboxId={listboxId}
            expanded={isSearching && searchResults.length > 0}
            activeOptionId={selectedResult ? getOptionId(selectedResultIndex) : undefined}
            showScrollHairline={showSearchHairline}
            onQueryChange={changeSearchQuery}
            onKeyDown={handleSearchKeyDown}
          />
        </div>

        {/* Short compact band: Back to app sits in the list (first while browsing, after results while searching). */}
        {compact && !isSearching ? <CompactListBack onBack={onBack} /> : null}

        {isSearching ? (
          <SettingsSearchResultsList
            results={searchResults}
            selectedIndex={selectedResultIndex}
            query={searchQuery}
            listboxId={listboxId}
            getOptionId={getOptionId}
            repoSectionById={repoSectionById}
            groupTitleById={groupTitleById}
            hiddenResultCount={hiddenResultCount}
            // The deferred ranking can trail typing by a frame; don't announce a false empty state.
            pending={deferredSearchQuery !== searchQuery}
            onSelect={pickResult}
            onScroll={handleListScroll}
          />
        ) : null}
        {compact && isSearching ? <CompactListBack onBack={onBack} /> : null}

        {!isSearching && showSetupGuideTopRow ? (
          <div
            className={cn(
              'border-b px-3 pb-2 transition-colors',
              showOnboardingHairline ? 'border-worktree-sidebar-divider' : 'border-transparent'
            )}
          >
            <SettingsSetupGuideNavRow
              progress={setupGuideProgress}
              setupActive={setupActive}
              onSelect={() => selectSection('setup-guide')}
            />
          </div>
        ) : null}

        {/* Not rendered while searching so typing never re-renders every project row. */}
        {isSearching ? null : (
          <SettingsSidebarNavList
            generalGroups={generalGroups}
            repoSections={repoSections}
            projectTree={projectTree}
            collapsedGroupIds={collapsedGroupIds}
            onToggleGroup={toggleGroup}
            activeCheckout={resolvedActiveCheckout}
            revealRequestTick={revealRequestTick}
            activeSectionId={activeSectionId}
            compact={compact}
            setupRowVisible={showSetupGuideTopRow}
            onSelect={selectSection}
            onScroll={handleListScroll}
          />
        )}
      </nav>
    </aside>
  )
}

function CompactListBack({ onBack }: { onBack: () => void }): React.JSX.Element {
  return (
    <div data-settings-drawer-back-list="" className="px-3">
      <SettingsBackButton onBack={onBack} />
    </div>
  )
}

function SettingsBackButton({ onBack }: { onBack: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      onClick={onBack}
      className="flex h-8 w-full items-center gap-2 rounded-lg px-3 text-left text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:bg-worktree-sidebar-accent/60 hover:text-worktree-sidebar-foreground focus-visible:ring-[3px] focus-visible:ring-worktree-sidebar-ring/50"
    >
      <ArrowLeft className="size-4 shrink-0" />
      <span className="truncate">
        {t('auto.components.settings.SettingsSidebar.60f8a673a7', 'Back to app')}
      </span>
    </button>
  )
}
