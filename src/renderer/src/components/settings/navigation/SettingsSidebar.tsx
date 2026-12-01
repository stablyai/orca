import type { KeyboardEvent, RefObject } from 'react'
import { useDeferredValue, useId, useMemo, useState } from 'react'
import { ArrowLeft, PanelLeftClose } from 'lucide-react'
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
import {
  rankSettingsSearchResults,
  SETTINGS_SEARCH_RESULT_LIMIT,
  type SettingsSearchResult
} from './settings-search-results'
import { SettingsSearchField, SettingsSearchResultsList } from './SettingsSidebarSearch'
import { useSettingsNavDrawer } from '../page/settings-nav-drawer-context'
import type { SettingsActionAuthority } from '../page/settings-view-model'
import {
  SettingsSidebarNavList,
  type NavGroup,
  type RepoNavSection
} from './SettingsSidebarNavList'

type SettingsSidebarProps = {
  activeSectionId: string
  settings: GlobalSettings | null
  generalGroups: NavGroup[]
  repoSections: RepoNavSection[]
  searchCandidates: readonly SettingsSearchResult[]
  searchInputRef?: RefObject<HTMLInputElement | null>
  searchAutoFocus?: boolean
  onBack: () => void
  onSelectSection: (sectionId: string, authority?: SettingsActionAuthority) => Promise<boolean>
  onOpenSearchResult: (
    result: SettingsSearchResult,
    authority?: SettingsActionAuthority
  ) => Promise<boolean>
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
  const selectSection = (sectionId: string): void =>
    runPick((authority) => onSelectSection(sectionId, authority))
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
  const getOptionId = (index: number): string => `${listboxId}-option-${index}`

  const pickResult = (result: SettingsSearchResult): void => {
    setSelectedResultKey(result.key)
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
  const setupGuideProgress = useSettingsSetupGuideProgress(true)
  const leftSidebarStyle = useMemo(() => resolveLeftSidebarStyleVariables(settings), [settings])
  const setupActive = activeSectionId === 'setup-guide'
  // Hiding the app-sidebar prompt must not remove Settings’ stable checklist entry.
  const showSetupGuideTopRow =
    setupGuideProgress.ready && setupGuideProgress.doneCount < setupGuideProgress.total
  return (
    <aside
      className="flex w-[280px] shrink-0 flex-col border-r border-worktree-sidebar-border bg-worktree-sidebar"
      style={leftSidebarStyle}
      data-compact={compact ? '' : undefined}
      data-open={drawer.open ? '' : undefined}
      // Closed compact drawer: off-canvas and out of Tab order; the open one leaves the rail live.
      inert={(compact && !drawer.open) || undefined}
    >
      <nav
        id={drawer.drawerId || undefined}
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
            className="box-border flex h-12 shrink-0 items-center border-b border-worktree-sidebar-divider px-3"
          >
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
            searchAutoFocus={searchAutoFocus && !compact}
            query={searchQuery}
            listboxId={listboxId}
            expanded={isSearching && searchResults.length > 0}
            activeOptionId={selectedResult ? getOptionId(selectedResultIndex) : undefined}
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
          />
        ) : null}
        {compact && isSearching ? <CompactListBack onBack={onBack} /> : null}

        {!isSearching && showSetupGuideTopRow ? (
          <div className="border-b border-worktree-sidebar-divider px-3 py-3">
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
            activeSectionId={activeSectionId}
            compact={compact}
            setupRowVisible={showSetupGuideTopRow}
            onSelect={selectSection}
          />
        )}
      </nav>
    </aside>
  )
}

function CompactListBack({ onBack }: { onBack: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-settings-drawer-back-list="" className="px-3">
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
  )
}
