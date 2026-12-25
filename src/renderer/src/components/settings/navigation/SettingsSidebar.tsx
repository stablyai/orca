import type { KeyboardEvent, RefObject } from 'react'
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '../../ui/button'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { cn } from '@/lib/class-names'
import type { SettingsSetupGuideProgress } from '../setup-guide/settings-setup-guide-progress'

import { useTranslate } from '@/i18n/use-translate'
import { resolveLeftSidebarStyleVariables } from '@/app-shell/appearance/left-sidebar-appearance'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  rankSettingsSearchResults,
  SETTINGS_SEARCH_RESULT_LIMIT,
  type SettingsSearchResult
} from './settings-search-results'
import { scrollActiveSettingsNavItemIntoView } from './settings-navigation-foundations'
import { SettingsSearchField, SettingsSearchResultsList } from './SettingsSidebarSearch'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'
import { SettingsSidebarAccountRow } from './SettingsSidebarAccountRow'
import { SettingsSidebarProjectsHeading } from './SettingsSidebarProjectsHeading'
import { SettingsSidebarSetupGuideRow } from './SettingsSidebarSetupGuideRow'
import {
  SettingsProjectGroupNav,
  useSettingsProjectGroupCollapse,
  useSettingsProjectSuffixes
} from './SettingsProjectGroupNav'
import type { SettingsProjectTreeNode } from './settings-project-tree'
import type { SettingsProjectHostSelection } from './settings-project-list'
import { appStoreActions } from '@/store/actions'
import {
  SettingsSidebarPageItem,
  SettingsSidebarPageGroups,
  type SettingsSidebarPage,
  type SettingsSidebarPageGroup
} from './SettingsSidebarPageNav'

type SettingsSidebarProps = {
  activeSectionId: string
  activeCheckout?: ProjectHostSetup
  revealRequestTick?: number
  settings: GlobalSettings | null
  pageGroups: readonly SettingsSidebarPageGroup[]
  /** Every page, including pinned ones, for search breadcrumbs. */
  pageRows: readonly SettingsSidebarPage[]
  repoSections: SettingsProjectNavSection[]
  projectTree: readonly SettingsProjectTreeNode[]
  searchCandidates: readonly SettingsSearchResult[]
  searchInputRef?: RefObject<HTMLInputElement | null>
  searchAutoFocus?: boolean
  setupGuideProgress?: SettingsSetupGuideProgress
  inSheet?: boolean
  onSkipToContent?: () => void
  onBack: () => void
  onSelectSection: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
  onPreloadSection?: (sectionId: string) => void
  onOpenSearchResult: (result: SettingsSearchResult) => void
}

export function SettingsSidebar({
  activeSectionId,
  activeCheckout,
  revealRequestTick = 0,
  settings,
  pageGroups,
  pageRows,
  repoSections,
  projectTree,
  searchCandidates,
  searchInputRef,
  searchAutoFocus = false,
  setupGuideProgress,
  inSheet,
  onSkipToContent,
  onBack,
  onSelectSection,
  onPreloadSection,
  onOpenSearchResult
}: SettingsSidebarProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchInputQuery')
  const setSearchQuery = appStoreActions.setSettingsSearchQuery
  const navScrollRef = useRef<HTMLDivElement>(null)
  const listboxId = useId()
  // Ranking follows the deferred query so a large catalog never blocks typing.
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const rankedResults = useMemo(
    () => rankSettingsSearchResults(deferredSearchQuery, searchCandidates),
    [searchCandidates, deferredSearchQuery]
  )
  const searchResults = useMemo(
    () => rankedResults.slice(0, SETTINGS_SEARCH_RESULT_LIMIT),
    [rankedResults]
  )
  const hiddenResultCount = rankedResults.length - searchResults.length
  const isSearching = searchQuery.trim() !== ''
  const searchPending = deferredSearchQuery !== searchQuery
  // The first result is highlighted until the user moves or picks, so Enter opens it.
  const [selectedResultKey, setSelectedResultKey] = useState<string | null>(null)
  const indexOfSelection = (results: readonly SettingsSearchResult[]): number =>
    Math.max(
      0,
      results.findIndex((result) => result.key === selectedResultKey)
    )
  const selectedResultIndex = indexOfSelection(searchResults)
  const selectedResult =
    isSearching && !searchPending ? searchResults[selectedResultIndex] : undefined
  const repoSectionById = useMemo(
    () => new Map(repoSections.map((section) => [section.id, section] as const)),
    [repoSections]
  )
  const projectSuffixes = useSettingsProjectSuffixes(repoSections)
  const pageTitleBySectionId = useMemo(
    () =>
      new Map(
        pageRows.flatMap((page) => [
          ...page.members.map(({ id }) => [id, page.title] as const),
          ...page.children.map((child) => [child.id, page.title] as const)
        ])
      ),
    [pageRows]
  )
  const pinnedPages = useMemo(
    () => pageRows.filter((page) => !pageGroups.some((group) => group.pages.includes(page))),
    [pageGroups, pageRows]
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
    onOpenSearchResult(result)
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
    if (!isSearching || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
      return
    }
    // Fast typists can submit before the deferred ranking catches up.
    const results = searchPending
      ? rankSettingsSearchResults(searchQuery, searchCandidates).slice(
          0,
          SETTINGS_SEARCH_RESULT_LIMIT
        )
      : searchResults
    const count = results.length
    if (!count) {
      return
    }
    event.preventDefault()
    const index = indexOfSelection(results)
    if (event.key === 'Enter') {
      pickResult(results[index])
      return
    }
    const nextIndex = (index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
    setSelectedResultKey(results[nextIndex].key)
  }
  const leftSidebarStyle = useMemo(() => resolveLeftSidebarStyleVariables(settings), [settings])
  // Hiding the app-sidebar prompt must not remove Settings’ stable checklist entry.
  const showSetupGuide =
    setupGuideProgress?.ready && setupGuideProgress.doneCount < setupGuideProgress.total
  const resolvedActiveCheckout =
    activeCheckout ?? repoSectionById.get(activeSectionId)?.activeCheckout
  useEffect(() => {
    if (isSearching) {
      return
    }
    scrollActiveSettingsNavItemIntoView(navScrollRef.current)
    const frameId = requestAnimationFrame(() =>
      scrollActiveSettingsNavItemIntoView(navScrollRef.current)
    )
    return () => cancelAnimationFrame(frameId)
  }, [
    activeSectionId,
    resolvedActiveCheckout,
    revealRequestTick,
    isSearching,
    showSetupGuide,
    repoSections.length,
    projectTree.length
  ])
  const navItemClassName = (isActive: boolean): string =>
    cn(
      'flex w-full items-center gap-2 min-h-8 rounded-md px-3 py-1 text-left text-[13px] leading-5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
      isActive
        ? 'bg-worktree-sidebar-accent font-medium text-worktree-sidebar-accent-foreground'
        : 'text-worktree-sidebar-foreground/80 hover:bg-worktree-sidebar-accent/70 hover:text-worktree-sidebar-foreground'
    )
  const pageNav = {
    activeSectionId,
    navItemClassName,
    onSelectSection: (sectionId: string) => onSelectSection(sectionId),
    onPreloadSection
  }

  return (
    <aside
      data-settings-sidebar=""
      aria-label={t('settings.breadcrumb.settings', 'Settings')}
      className={cn(
        '@container relative flex min-h-0 shrink-0 flex-col bg-worktree-sidebar',
        inSheet ? 'w-full flex-1' : 'w-64 border-r border-worktree-sidebar-border'
      )}
      style={leftSidebarStyle}
    >
      {/* Match SettingsHeader's 48px height so Back to app aligns across the sidebar edge. */}
      <div className={cn('flex h-12 shrink-0 items-center px-3', inSheet && 'pr-12')}>
        <Button
          type="button"
          variant="ghost-muted-inset"
          onClick={onBack}
          className="h-8 w-full justify-start"
        >
          <ArrowLeft className="size-4 shrink-0" />
          <span className="truncate">
            {t('auto.components.settings.SettingsSidebar.60f8a673a7', 'Back to app')}
          </span>
        </Button>
      </div>

      <SettingsSearchField
        searchInputRef={searchInputRef}
        searchAutoFocus={searchAutoFocus}
        query={searchQuery}
        listboxId={listboxId}
        expanded={isSearching && searchResults.length > 0}
        activeOptionId={selectedResult ? getOptionId(selectedResultIndex) : undefined}
        onQueryChange={changeSearchQuery}
        onKeyDown={handleSearchKeyDown}
      />

      {isSearching ? (
        <SettingsSearchResultsList
          results={searchResults}
          selectedIndex={selectedResultIndex}
          query={deferredSearchQuery}
          listboxId={listboxId}
          getOptionId={getOptionId}
          repoSectionById={repoSectionById}
          projectSuffixes={projectSuffixes}
          pageTitleBySectionId={pageTitleBySectionId}
          hiddenResultCount={hiddenResultCount}
          pending={searchPending}
          onClear={() => {
            changeSearchQuery('')
            searchInputRef?.current?.focus()
          }}
          onSelect={pickResult}
        />
      ) : null}

      {onSkipToContent ? (
        <Button
          size="sm"
          className="absolute inset-x-3 top-13 z-10 not-focus-visible:sr-only"
          onClick={onSkipToContent}
        >
          {t('settings.navigation.skip', 'Skip to settings content')}
        </Button>
      ) : null}

      {/* Not rendered while searching so typing never re-renders every project row. */}
      {isSearching ? null : (
        <div
          ref={navScrollRef}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto scrollbar-sleek pt-3',
            // Both paddings keep rows clear of the fade above the pinned account.
            pinnedPages.length > 0 ? 'pb-10 scroll-pb-10 mask-b-from-[calc(100%-2.5rem)]' : 'pb-3',
            inSheet && 'scrollbar-sleek-persistent'
          )}
        >
          <div className="space-y-5 ps-3 pe-[max(0px,calc(0.75rem_-_100cqi_+_100%))]">
            <SettingsSidebarPageGroups
              groups={pageGroups}
              topGroupEnd={
                showSetupGuide ? (
                  <SettingsSidebarSetupGuideRow progress={setupGuideProgress} {...pageNav} />
                ) : null
              }
              {...pageNav}
            />

            <div className="space-y-1">
              <SettingsSidebarProjectsHeading count={repoSections.length} {...pageNav} />

              {projectTree.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  <SettingsProjectGroupNav
                    nodes={projectTree}
                    collapsedGroupIds={collapsedGroupIds}
                    onToggleGroup={toggleGroup}
                    activeSectionId={activeSectionId}
                    activeCheckout={resolvedActiveCheckout}
                    projectSuffixes={projectSuffixes}
                    navItemClassName={navItemClassName}
                    onSelectSection={onSelectSection}
                  />
                </div>
              ) : (
                <p className="px-3 text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.SettingsSidebar.df38d612b7',
                    'No projects added yet.'
                  )}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
      {isSearching || pinnedPages.length === 0 ? null : (
        <div className="shrink-0 px-2 pb-2">
          {pinnedPages.map((page) =>
            page.id === 'orca-account' ? (
              <SettingsSidebarAccountRow key={page.id} page={page} {...pageNav} />
            ) : (
              <SettingsSidebarPageItem key={page.id} page={page} {...pageNav} />
            )
          )}
        </div>
      )}
    </aside>
  )
}
