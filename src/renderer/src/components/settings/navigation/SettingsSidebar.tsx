import type { KeyboardEvent, RefObject } from 'react'
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type {
  SettingsNavIcon,
  SettingsNavInstallStatus
} from '@/components/settings/navigation/settings-navigation-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import { SetupGuideProgressRing } from '../../setup-guide/SetupGuideProgressRing'
import {
  useSettingsSetupGuideProgress,
  type SettingsSetupGuideProgress
} from '../setup-guide/settings-setup-guide-progress'

import { useTranslate } from '@/i18n/use-translate'
import { resolveLeftSidebarStyleVariables } from '@/app-shell/appearance/left-sidebar-appearance'
import { useAppStore } from '@/store/index'
import { BotAvatar } from '../../bots/BotAvatar'
import type { Bot } from '../../../../../shared/bot-types'
import {
  rankSettingsSearchResults,
  SETTINGS_SEARCH_RESULT_LIMIT,
  type SettingsSearchResult
} from './settings-search-results'
import { WorkspaceCleanupNavProgress } from '../../workspace-cleanup/removal/run/WorkspaceCleanupNavProgress'
import { scrollActiveSettingsNavItemIntoView } from './settings-navigation-foundations'
import { SettingsSearchField, SettingsSearchResultsList } from './SettingsSidebarSearch'
import {
  SettingsProjectNavRow,
  selectSettingsCheckoutHostLabel,
  type SettingsProjectNavSection
} from './SettingsProjectNavRow'
import type { SettingsProjectHostSelection } from './settings-project-list'
import { getSettingsProjectNameSuffixes } from './settings-checkout-list'

type NavSection = {
  id: string
  title: string
  icon: SettingsNavIcon
  badge?: string
  installStatus?: SettingsNavInstallStatus
  bot?: Pick<Bot, 'id' | 'name' | 'avatar' | 'hostId'>
}

type NavGroup = {
  id: string
  title: string
  sections: NavSection[]
}

type SettingsSidebarProps = {
  activeSectionId: string
  settings: GlobalSettings | null
  generalGroups: NavGroup[]
  repoSections: SettingsProjectNavSection[]
  searchCandidates: readonly SettingsSearchResult[]
  searchInputRef?: RefObject<HTMLInputElement | null>
  searchAutoFocus?: boolean
  onBack: () => void
  onSelectSection: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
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

type SettingsSetupGuideRowProps = {
  progress: SettingsSetupGuideProgress
  setupActive: boolean
  onSelect: () => void
}

function SettingsSetupGuideNavRow({
  progress,
  setupActive,
  onSelect
}: SettingsSetupGuideRowProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      aria-current={setupActive ? 'page' : undefined}
      aria-label={t(
        'auto.components.settings.SettingsSidebar.82db1b7de4',
        'Onboarding checklist, {{value0}} of {{value1}} done. Show setup guide.',
        { value0: progress.doneCount, value1: progress.total }
      )}
      onClick={() => onSelect()}
      className={cn(
        'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-worktree-sidebar-ring/50',
        setupActive
          ? 'bg-worktree-sidebar-accent font-medium text-worktree-sidebar-accent-foreground'
          : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8 hover:text-worktree-sidebar-foreground'
      )}
    >
      <SetupGuideProgressRing
        done={progress.doneCount}
        total={progress.total}
        sizeClassName="size-4"
        tooltipLabel={t(
          'auto.components.settings.SettingsSidebar.progressComplete',
          '{{value0}}/{{value1}} complete',
          { value0: progress.doneCount, value1: progress.total }
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-medium leading-4">
          {t('auto.components.settings.SettingsSidebar.6503182299', 'Onboarding checklist')}
        </span>
      </span>
    </button>
  )
}

export function SettingsSidebar({
  activeSectionId,
  settings,
  generalGroups,
  repoSections,
  searchCandidates,
  searchInputRef,
  searchAutoFocus = false,
  onBack,
  onSelectSection,
  onOpenSearchResult
}: SettingsSidebarProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStore((state) => state.settingsSearchInputQuery)
  const setSearchQuery = useAppStore((state) => state.setSettingsSearchQuery)
  const navScrollRef = useRef<HTMLDivElement>(null)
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
  const selectedResultIndex = Math.max(
    0,
    searchResults.findIndex((result) => result.key === selectedResultKey)
  )
  const selectedResult = isSearching ? searchResults[selectedResultIndex] : undefined
  const repoSectionById = useMemo(
    () => new Map(repoSections.map((section) => [section.id, section] as const)),
    [repoSections]
  )
  const sameNameProjects = useMemo(() => {
    const titleCounts = new Map<string, number>()
    for (const { title } of repoSections) {
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1)
    }
    return repoSections.flatMap(({ id, title, project }) => {
      if ((titleCounts.get(title) ?? 0) < 2 || !project) {
        return []
      }
      const setup = project.setups.find((entry) => entry.repoId === project.representativeRepoId)
      return setup ? [{ id, title, setup }] : []
    })
  }, [repoSections])
  const sameNameHosts = useAppStore(
    useShallow((state) =>
      sameNameProjects.map(({ setup }) => selectSettingsCheckoutHostLabel(state, setup, t))
    )
  )
  const projectSuffixes = useMemo(
    () =>
      getSettingsProjectNameSuffixes(
        sameNameProjects.map((entry, index) => ({ ...entry, host: sameNameHosts[index] }))
      ),
    [sameNameHosts, sameNameProjects]
  )
  const groupTitleById = useMemo(
    () => new Map(generalGroups.map((group) => [group.id, group.title] as const)),
    [generalGroups]
  )
  const getOptionId = (index: number): string => `${listboxId}-option-${index}`

  const pickResult = (result: SettingsSearchResult): void => {
    setSelectedResultKey(result.key)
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
  const setupGuideProgress = useSettingsSetupGuideProgress(true)
  const leftSidebarStyle = useMemo(() => resolveLeftSidebarStyleVariables(settings), [settings])
  const setupActive = activeSectionId === 'setup-guide'
  // Hiding the app-sidebar prompt must not remove Settings’ stable checklist entry.
  const showSetupGuideTopRow =
    setupGuideProgress.ready && setupGuideProgress.doneCount < setupGuideProgress.total
  const activeCheckout = repoSectionById.get(activeSectionId)?.activeCheckout
  useEffect(() => {
    if (isSearching) {
      return
    }
    scrollActiveSettingsNavItemIntoView(navScrollRef.current)
    const frameId = requestAnimationFrame(() =>
      scrollActiveSettingsNavItemIntoView(navScrollRef.current)
    )
    return () => cancelAnimationFrame(frameId)
  }, [activeSectionId, activeCheckout, isSearching, showSetupGuideTopRow, repoSections.length])
  const navItemClassName = (isActive: boolean): string =>
    cn(
      'flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-worktree-sidebar-ring/50',
      isActive
        ? 'bg-worktree-sidebar-accent font-medium text-worktree-sidebar-accent-foreground ring-1 ring-worktree-sidebar-ring/25'
        : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-accent/60 hover:text-worktree-sidebar-foreground'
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
    'ml-auto shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300'

  return (
    <aside
      className="flex w-[280px] shrink-0 flex-col border-r border-worktree-sidebar-border bg-worktree-sidebar"
      style={leftSidebarStyle}
    >
      {/* Same 48px height as SettingsHeader so both bottom borders meet in one line. */}
      <div className="box-border flex h-12 shrink-0 items-center border-b border-worktree-sidebar-divider px-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="w-full justify-start gap-2 text-[13px] text-muted-foreground"
        >
          <ArrowLeft className="size-4" />
          {t('auto.components.settings.SettingsSidebar.60f8a673a7', 'Back to app')}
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
          query={searchQuery}
          listboxId={listboxId}
          getOptionId={getOptionId}
          repoSectionById={repoSectionById}
          groupTitleById={groupTitleById}
          hiddenResultCount={hiddenResultCount}
          // The deferred ranking can trail typing by a frame; don't announce a false empty state.
          pending={deferredSearchQuery !== searchQuery}
          onSelect={pickResult}
        />
      ) : null}

      {!isSearching && showSetupGuideTopRow ? (
        <div className="border-b border-worktree-sidebar-divider px-3 py-3">
          <SettingsSetupGuideNavRow
            progress={setupGuideProgress}
            setupActive={setupActive}
            onSelect={() => onSelectSection('setup-guide')}
          />
        </div>
      ) : null}

      {/* Not rendered while searching so typing never re-renders every project row. */}
      {isSearching ? null : (
        <div
          ref={navScrollRef}
          className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek px-3 py-4"
        >
          <div className="space-y-5">
            {generalGroups.map((group) => (
              <div key={group.id} className="space-y-2">
                <p className="px-3 text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
                  {group.title}
                </p>
                <div className="space-y-1">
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
                          onClick={() => onSelectSection(section.id)}
                          className={navItemClassName(isActive)}
                        >
                          {section.bot ? (
                            <BotAvatar
                              bot={section.bot}
                              className="size-4 rounded-[4px] text-3xs"
                            />
                          ) : (
                            <Icon className="size-4 shrink-0" />
                          )}
                          <span className="truncate">{section.title}</span>
                          {section.id === 'workspace-cleanup' ? (
                            <WorkspaceCleanupNavProgress />
                          ) : null}
                          {isVisibleInstallStatus(section.installStatus) ? (
                            <span className={installStatusClassName}>
                              {installStatusLabel(section.installStatus)}
                            </span>
                          ) : section.badge ? (
                            <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider text-muted-foreground">
                              {section.badge}
                            </span>
                          ) : null}
                        </button>
                      )
                    })}
                </div>
              </div>
            ))}

            <div className="space-y-2">
              <p className="px-3 text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
                {t('auto.components.settings.SettingsSidebar.5c9669ff9c', 'Projects')}
              </p>

              {repoSections.length > 0 ? (
                <div className="space-y-1">
                  {repoSections.map((section) => (
                    <SettingsProjectNavRow
                      key={section.project?.selectionKey ?? section.id}
                      section={section}
                      suffix={projectSuffixes.get(section.id)}
                      active={activeSectionId === section.id}
                      activeCheckout={activeCheckout}
                      navItemClassName={navItemClassName}
                      onSelectSection={onSelectSection}
                    />
                  ))}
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
    </aside>
  )
}
