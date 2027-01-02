import { Fragment, useMemo, type ComponentType, type JSX, type ReactNode } from 'react'
import {
  ArrowUpDown,
  Eye,
  Folder,
  ListFilter,
  ListOrdered,
  Rows3,
  Server,
  SquareStack
} from 'lucide-react'
import {
  isMainWindow,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { optionRowClass, OptionRowValue } from './OptionRowValue'
import { OptionChoiceSubmenu } from './OptionChoiceSubmenu'
import SidebarRepositoryFilterSection from './SidebarRepositoryFilterSection'
import { useProjectFilterEntries } from './use-project-filter-entries'
import {
  HidePoppedOutWorkspacesFilterRow,
  WorkspaceFilterOptionRow
} from './workspace-filter-option-row'
import {
  getSidebarHostVisibilityLabel,
  shouldShowHostScopeControls,
  type SidebarHostOption
} from './sidebar-host-options'
import { useSidebarHostScopeOptions } from './use-sidebar-host-scope-options'
import { SidebarHostScopeMenuSection } from './SidebarHostScopeMenuSection'
import { PROJECT_ORDER_OPTIONS, SORT_OPTIONS } from './sidebar-workspace-option-items'
import {
  WorktreeCardLayoutMenuItem,
  WorktreeCardPropertiesMenuItem
} from '../../workspace-card/surface/worktree-card-option-items'
import { WorktreeCardDisplayMenuItem } from '../../workspace-card/surface/worktree-card-display-menu'
import {
  getShownWorkspaceViewSections,
  type WorkspaceViewOptionKey,
  type WorkspaceViewSection
} from '#shared/workspace-view/workspace-view-options'
import { withoutHiddenRepos } from '#shared/project/catalog/hidden-projects'
import { useTranslate } from '@/i18n/use-translate'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { UnifiedSidebarOptionItems } from '../../threads/unified/UnifiedSidebarOptionItems'
import { SidebarGroupByToggle } from './SidebarGroupByToggle'
import { HideBotCreatedFilterRow } from '@/components/bots/sidebar/HideBotCreatedFilterRow'
import { useHideBotFilterOffered } from '@/components/bots/sidebar/use-hide-bot-filter-offered'
import {
  WORKTREE_CARD_STYLES,
  isWorktreeCardStyle,
  isWorktreeCardStyleInSettings,
  selectDrawsNewWorktreeCards,
  selectSavedWorktreeCardStyle
} from '@/store/appearance/worktree-card-style'
import { saveWorktreeCardStyle } from '../../workspace-card/template/save-worktree-card-style'
import { useWorktreeCardStyleLabels } from '../../workspace-card/template/use-worktree-card-style-labels'

const clearProjectFilter = (): void => appStoreActions.setFilterRepoIds([])

type OptionItemProps = {
  /** The Unified sidebar's menu alone names its rows with icons. */
  icon?: ReactNode
  preserveWorkspaceBoardOpen: boolean
  hostOptions: SidebarHostOption[]
}

function CardStyleOption({ icon, preserveWorkspaceBoardOpen }: OptionItemProps): JSX.Element {
  const t = useTranslate()
  const savedStyle = useAppStoreKey('settings', (settings) =>
    selectSavedWorktreeCardStyle(settings)
  )
  const { updateSettings } = appStoreActions
  const labels = useWorktreeCardStyleLabels()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className={optionRowClass(icon, true)}>
          <span>
            {t('auto.components.settings.ExperimentalPane.worktreeCardStyle.title', 'Card style')}
          </span>
          {icon ? (
            <OptionRowValue>{labels[savedStyle]}</OptionRowValue>
          ) : (
            <span className="text-2xs font-medium text-muted-foreground">{labels[savedStyle]}</span>
          )}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        className="w-44"
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <DropdownMenuRadioGroup
          value={savedStyle}
          onValueChange={(value) => {
            if (isWorktreeCardStyle(value)) {
              saveWorktreeCardStyle(value, 'options_menu', updateSettings)
            }
          }}
        >
          {WORKTREE_CARD_STYLES.map((style) => (
            <DropdownMenuRadioItem
              key={style}
              value={style}
              // Keep the menu open for comparing styles, like OptionChoiceSubmenu.
              onSelect={(e) => e.preventDefault()}
            >
              {labels[style]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

function HostsOptionItem({
  icon,
  preserveWorkspaceBoardOpen,
  hostOptions
}: OptionItemProps): JSX.Element {
  const t = useTranslate()
  const visibleWorkspaceHostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const { setWorkspaceHostScope, setVisibleWorkspaceHostIds } = appStoreActions
  return (
    <SidebarHostScopeMenuSection
      icon={icon}
      hostVisibilityLabel={getSidebarHostVisibilityLabel(visibleWorkspaceHostIds, hostOptions, t)}
      hostOptions={hostOptions}
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
      setWorkspaceHostScope={setWorkspaceHostScope}
      visibleWorkspaceHostIds={visibleWorkspaceHostIds}
      setVisibleWorkspaceHostIds={setVisibleWorkspaceHostIds}
    />
  )
}

function GroupByOptionItem(): JSX.Element {
  const groupBy = useAppStoreKey('groupBy')
  const { setGroupBy } = appStoreActions
  return (
    <div className="px-2 pt-0.5 pb-1">
      <SidebarGroupByToggle groupBy={groupBy} setGroupBy={setGroupBy} />
    </div>
  )
}

function GroupProjectsByHostOptionItem(): JSX.Element {
  const t = useTranslate()
  const groupProjectsByHost = useAppStoreKey('groupProjectsByHost')
  return (
    <DropdownMenuCheckboxItem
      checked={groupProjectsByHost}
      onCheckedChange={appStoreActions.setGroupProjectsByHost}
    >
      {t('sidebar.projectsSection.groupByHost', 'Group by host')}
    </DropdownMenuCheckboxItem>
  )
}

function SortByOptionItem({ icon, preserveWorkspaceBoardOpen }: OptionItemProps): JSX.Element {
  const t = useTranslate()
  const sortBy = useAppStoreKey('sortBy')
  const { setSortBy } = appStoreActions
  return (
    <OptionChoiceSubmenu
      icon={icon}
      label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.7bada3b1ab', 'Sort by')}
      choices={SORT_OPTIONS}
      value={sortBy}
      onChange={setSortBy}
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
    />
  )
}

function ProjectOrderOptionItem({
  icon,
  preserveWorkspaceBoardOpen
}: OptionItemProps): JSX.Element {
  const t = useTranslate()
  const projectOrderBy = useAppStoreKey('projectOrderBy')
  const { setProjectOrderBy } = appStoreActions
  return (
    <OptionChoiceSubmenu
      icon={icon}
      label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.09faabd875', 'Project order')}
      choices={PROJECT_ORDER_OPTIONS}
      value={projectOrderBy}
      onChange={setProjectOrderBy}
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
    />
  )
}

/** One desktop control per shared option; a new option fails to compile until it has one. */
const OPTION_ITEMS: Record<WorkspaceViewOptionKey, ComponentType<OptionItemProps>> = {
  hosts: HostsOptionItem,
  projects: SidebarRepositoryFilterSection,
  groupBy: GroupByOptionItem,
  sortBy: SortByOptionItem,
  projectOrderBy: ProjectOrderOptionItem,
  cardLayout: WorktreeCardLayoutMenuItem,
  cardProperties: WorktreeCardPropertiesMenuItem,
  cardDisplay: WorktreeCardDisplayMenuItem,
  hideSleepingWorkspaces: () => <WorkspaceFilterOptionRow optionKey="hideSleepingWorkspaces" />,
  alwaysShowDefaultBranchWorkspace: () => (
    <WorkspaceFilterOptionRow optionKey="alwaysShowDefaultBranchWorkspace" />
  ),
  hideDefaultBranchWorkspace: () => (
    <WorkspaceFilterOptionRow optionKey="hideDefaultBranchWorkspace" />
  ),
  hideAutomationGeneratedWorkspaces: () => (
    <WorkspaceFilterOptionRow optionKey="hideAutomationGeneratedWorkspaces" />
  ),
  hideCliCreatedWorkspaces: () => <WorkspaceFilterOptionRow optionKey="hideCliCreatedWorkspaces" />,
  hideWorkspacesFromOtherDevices: () => (
    <WorkspaceFilterOptionRow optionKey="hideWorkspacesFromOtherDevices" />
  ),
  hideDetachedHeadWorkspaces: () => (
    <WorkspaceFilterOptionRow optionKey="hideDetachedHeadWorkspaces" />
  )
}

const OPTION_ICONS: Partial<Record<WorkspaceViewOptionKey, ReactNode>> = {
  hosts: <Server className="p-px" />,
  projects: <Folder className="p-px" />,
  sortBy: <ArrowUpDown />,
  projectOrderBy: <ListOrdered />,
  cardLayout: <Rows3 />,
  cardProperties: <Eye />,
  cardDisplay: <Eye />
}

/** A section's heading in the projects' options menu; the Bots options menu uses it too. */
export function SectionHeading({ section }: { section: WorkspaceViewSection }): JSX.Element | null {
  const t = useTranslate()
  switch (section) {
    case 'show':
      return (
        <DropdownMenuLabel>
          {t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.selectionSection', 'Selection')}
        </DropdownMenuLabel>
      )
    case 'group':
      return (
        <DropdownMenuLabel>
          {t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.dc0bb670bc', 'Group by')}
        </DropdownMenuLabel>
      )
    case 'arrange':
      return null
    case 'filters':
      return (
        <div className="flex items-center justify-between px-2 py-1">
          <span className="text-[11px] font-semibold text-muted-foreground">
            {t('auto.components.sidebar.SidebarWorkspaceFilterSection.82594419ba', 'Filters')}
          </span>
        </div>
      )
  }
}

export function WorkspaceOptionsMenuItems({
  preserveWorkspaceBoardOpen = false,
  showClearProjectFilter,
  workspaceFilterCount
}: {
  preserveWorkspaceBoardOpen?: boolean
  showClearProjectFilter: boolean
  workspaceFilterCount: number
}): JSX.Element {
  const t = useTranslate()
  const allRepos = useUserManagedRepos()
  const listedRepos = useMemo(() => withoutHiddenRepos(allRepos), [allRepos])
  const projectCount = useProjectFilterEntries(listedRepos).length
  const groupBy = useAppStoreKey('groupBy')
  const showSleepingWorkspaces = useAppStoreKey('showSleepingWorkspaces')
  const hideWorkspacesFromOtherDevices = useAppStoreKey('hideWorkspacesFromOtherDevices')
  const newCardStyle = useAppStore(selectDrawsNewWorktreeCards)
  const showCardStyle = useAppStoreKey('settings', (settings) =>
    isWorktreeCardStyleInSettings(settings)
  )
  const runtimeEnvironmentCount = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) => runtimeEnvironments.length
  )
  const runtimeEnvironmentCatalogHydrated = useAppStoreKey('runtimeEnvironmentCatalogHydrated')
  const { hostOptions } = useSidebarHostScopeOptions()
  const projectScoped = isSecondaryAppWindow()
  const settings = useAppStoreKey('settings')
  const unifiedView = projectScoped ? null : unifiedSidebarView(settings)
  const threadListOnly = unifiedView?.workspaces === false
  // The one workspace filter the thread list follows.
  const threadBotFilter = useHideBotFilterOffered() && threadListOnly
  const sections = getShownWorkspaceViewSections({
    groupBy: threadListOnly ? (unifiedView.threadGroupBy === 'repo' ? 'repo' : 'none') : groupBy,
    hideSleepingWorkspaces: !showSleepingWorkspaces,
    hideWorkspacesFromOtherDevices,
    newCardStyle,
    hasRemoteHosts: projectScoped ? false : shouldShowHostScopeControls(hostOptions),
    projectCount: projectScoped ? 0 : projectCount,
    mayHaveServerHosts: !runtimeEnvironmentCatalogHydrated || runtimeEnvironmentCount > 0
  })
    .map((entry) =>
      projectScoped
        ? {
            ...entry,
            options: entry.options.filter((option) => option.key !== 'projectOrderBy')
          }
        : entry
    )
    .filter((entry) => entry.options.length > 0)

  const optionItems = ({ section, options }: (typeof sections)[number]): JSX.Element => {
    // The Unified sidebar draws its own grouping row; its thread list has no cards and sorts itself.
    const shown = options.filter(
      ({ key }) =>
        !unifiedView ||
        (key !== 'groupBy' &&
          (unifiedView.workspaces || section === 'show' || key === 'projectOrderBy'))
    )
    const items = shown.flatMap((option) => {
      const OptionItem = OPTION_ITEMS[option.key]
      const optionItem = (
        <OptionItem
          key={option.key}
          icon={unifiedView ? OPTION_ICONS[option.key] : undefined}
          preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
          hostOptions={hostOptions}
        />
      )
      if (!showCardStyle || (option.key !== 'cardLayout' && option.key !== 'cardDisplay')) {
        return optionItem
      }
      return [
        // Own key: each style shows different options, and a remount would close the open submenu.
        <CardStyleOption
          key="cardStyle"
          icon={unifiedView ? <SquareStack /> : undefined}
          preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
          hostOptions={hostOptions}
        />,
        optionItem
      ]
    })
    return (
      <>
        {unifiedView ? (
          <UnifiedSidebarOptionItems
            section={section}
            view={unifiedView}
            preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
          >
            {items}
          </UnifiedSidebarOptionItems>
        ) : (
          items
        )}
        {/* Desktop-only filters stay out of the shared mobile/desktop option list. */}
        {section === 'filters' && (
          <>
            <HidePoppedOutWorkspacesFilterRow />
            <HideBotCreatedFilterRow />
          </>
        )}
      </>
    )
  }
  const entryOf = (id: WorkspaceViewSection) => sections.find((entry) => entry.section === id)
  // The Unified sidebar arranges first and narrows last: filters one level down, Projects, Hosts.
  const filters = unifiedView?.workspaces ? entryOf('filters') : undefined
  const pickers = unifiedView ? entryOf('show') : undefined
  const shownSections = unifiedView
    ? sections.filter(({ section }) => section === 'arrange')
    : sections

  return (
    <>
      {showClearProjectFilter && (
        <>
          <DropdownMenuItem onSelect={clearProjectFilter}>
            {t(
              'auto.components.sidebar.SidebarWorkspaceOptionsMenu.clearProjectFilter',
              'Clear project filter'
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      {shownSections.map((entry, index) => (
        <Fragment key={entry.section}>
          {index > 0 && <DropdownMenuSeparator />}
          {unifiedView ? (
            <DropdownMenuLabel>{t('sidebar.unified.view', 'View')}</DropdownMenuLabel>
          ) : (
            <SectionHeading section={entry.section} />
          )}
          {optionItems(entry)}
          {groupBy === 'repo' &&
            isMainWindow() &&
            (unifiedView
              ? unifiedView.workspaces && entry.section === 'arrange'
              : entry.section === 'group') && <GroupProjectsByHostOptionItem />}
        </Fragment>
      ))}
      {filters || pickers || threadBotFilter ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('sidebar.unified.filter', 'Filter')}</DropdownMenuLabel>
        </>
      ) : null}
      {filters ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <ListFilter className="p-px" />
            <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
              <span>
                {t('auto.components.sidebar.SidebarWorkspaceFilterSection.82594419ba', 'Filters')}
              </span>
              {workspaceFilterCount > 0 ? (
                <OptionRowValue>{workspaceFilterCount}</OptionRowValue>
              ) : null}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent
            className="w-64"
            data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
          >
            {optionItems(filters)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : null}
      {threadBotFilter ? <HideBotCreatedFilterRow /> : null}
      {pickers ? optionItems({ ...pickers, options: pickers.options.toReversed() }) : null}
    </>
  )
}
