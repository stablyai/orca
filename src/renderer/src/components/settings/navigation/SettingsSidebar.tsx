import type { KeyboardEvent, RefObject } from 'react'
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Button } from '../../ui/button'
import type { SettingsNavSection, SettingsNavInstallStatus } from './settings-navigation-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { cn } from '@/lib/class-names'
import type { SettingsSetupGuideProgress } from '../setup-guide/settings-setup-guide-progress'

import { useTranslate } from '@/i18n/use-translate'
import { resolveLeftSidebarStyleVariables } from '@/app-shell/appearance/left-sidebar-appearance'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BotAvatar } from '../../bots/BotAvatar'
import {
  rankSettingsSearchResults,
  SETTINGS_SEARCH_RESULT_LIMIT,
  type SettingsSearchResult
} from './settings-search-results'
import { WorkspaceCleanupNavProgress } from '../../workspace-cleanup/removal/run/WorkspaceCleanupNavProgress'
import { scrollActiveSettingsNavItemIntoView } from './settings-navigation-foundations'
import { SettingsSearchField, SettingsSearchResultsList } from './SettingsSidebarSearch'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'
import { SettingsSidebarFooter } from './SettingsSidebarFooter'
import {
  SettingsProjectGroupNav,
  useSettingsProjectGroupCollapse,
  useSettingsProjectSuffixes
} from './SettingsProjectGroupNav'
import type { SettingsProjectTreeNode } from './settings-project-tree'
import type { SettingsProjectHostSelection } from './settings-project-list'
import { appStoreActions } from '@/store/actions'

type NavSection = Pick<
  SettingsNavSection,
  'id' | 'title' | 'icon' | 'badge' | 'installStatus' | 'bot' | 'botHostLabel'
>

type NavGroup = {
  id: string
  title: string
  sections: NavSection[]
}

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
  inSheet?: boolean
  onSkipToContent?: () => void
  onBack: () => void
  onSelectSection: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
  onPreloadSection?: (sectionId: string) => void
  onOpenSearchResult: (result: SettingsSearchResult) => void
}

type VisibleInstallStatus = Extract<
  SettingsNavInstallStatus,
  'update-available' | 'needs-attention'
>

function isVisibleInstallStatus(
  status: SettingsNavInstallStatus | undefined
): status is VisibleInstallStatus {
  return status === 'update-available' || status === 'needs-attention'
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
  const installStatusLabel = (status: VisibleInstallStatus): string => {
    switch (status) {
      case 'update-available':
        return t(
          'auto.components.skills.SkillFreshnessStatusPill.updateAvailable',
          'Update available'
        )
      case 'needs-attention':
        return t('auto.components.skills.SkillFreshnessStatusPill.needsAttention', 'Review skill')
    }
  }
  const installStatusClassName =
    'ml-auto shrink-0 rounded-full border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-3xs font-medium leading-none text-status-warning-foreground'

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
          groupTitleById={groupTitleById}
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
            'min-h-0 flex-1 overflow-y-auto scrollbar-sleek pt-3 pb-4',
            inSheet && 'scrollbar-sleek-persistent'
          )}
        >
          <div className="space-y-5 ps-3 pe-[max(0px,calc(0.75rem_-_100cqi_+_100%))]">
            {generalGroups.map((group) => (
              <div key={group.id} className="space-y-1">
                <p className="px-3 text-xs font-medium text-worktree-sidebar-foreground/65">
                  {group.title}
                </p>
                <div>
                  {group.sections
                    .filter((section) => section.id !== 'setup-guide')
                    .map((section) => {
                      const Icon = section.icon
                      const isActive = activeSectionId === section.id

                      return (
                        <button
                          key={section.id}
                          aria-current={isActive ? 'page' : undefined}
                          data-current={isActive ? 'true' : undefined}
                          onPointerEnter={() => onPreloadSection?.(section.id)}
                          onFocus={() => onPreloadSection?.(section.id)}
                          onClick={() => onSelectSection(section.id)}
                          className={navItemClassName(isActive)}
                        >
                          {section.bot ? (
                            <BotAvatar
                              bot={section.bot}
                              className="size-4 rounded-[4px] text-3xs"
                            />
                          ) : (
                            <Icon
                              className={cn(
                                'size-4 shrink-0',
                                !isActive && 'text-worktree-sidebar-foreground/65'
                              )}
                            />
                          )}
                          <span className="min-w-0 wrap-anywhere">
                            {section.bot && section.botHostLabel ? (
                              <>
                                {section.bot.name}
                                <span className="block text-xs leading-4 font-normal text-worktree-sidebar-foreground/65">
                                  {section.botHostLabel}
                                </span>
                              </>
                            ) : (
                              section.title
                            )}
                          </span>
                          {section.id === 'workspace-cleanup' ? (
                            <WorkspaceCleanupNavProgress />
                          ) : null}
                          {isVisibleInstallStatus(section.installStatus) ? (
                            <span className={installStatusClassName}>
                              {installStatusLabel(section.installStatus)}
                            </span>
                          ) : section.badge ? (
                            <span className="ml-auto shrink-0 rounded-md bg-worktree-sidebar-foreground/5 px-1.5 text-3xs font-medium leading-4 text-worktree-sidebar-foreground/70">
                              {section.badge}
                            </span>
                          ) : null}
                        </button>
                      )
                    })}
                </div>
              </div>
            ))}

            <div className="space-y-1">
              <p className="px-3 text-xs font-medium text-worktree-sidebar-foreground/65">
                {t('auto.components.settings.SettingsSidebar.5c9669ff9c', 'Projects')}
              </p>

              {projectTree.length > 0 ? (
                <div>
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
      {isSearching ? null : (
        <SettingsSidebarFooter
          count={repoSections.length}
          activeSectionId={activeSectionId}
          progress={showSetupGuide ? setupGuideProgress : null}
          onSelect={onSelectSection}
          onPreload={onPreloadSection}
          navItemClassName={navItemClassName}
        />
      )}
    </aside>
  )
}
