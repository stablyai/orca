import React from 'react'
import { ArrowUpDown, Ellipsis, ListCollapse, Loader2, RefreshCw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WorktreeOpenInMenuItems } from '@/components/sidebar/workspace-actions/open/WorktreeOpenInMenu'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { cn } from '@/lib/class-names'
import {
  defaultDirectionForSortBy,
  isDefaultFileExplorerSortOrder,
  isFileExplorerSortBy,
  isFileExplorerSortDirection,
  isTimeSortBy,
  type FileExplorerSortOrder
} from '../../../../../../shared/file-listing/file-explorer-sort'

type FileExplorerToolbarProps = {
  repoName: string
  worktreePath: string
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
  ownerUnresolved?: boolean
  workspaceId?: string | null
  /** An agent's folder shared with this account: it lives on its host, so nothing opens or copies a
   *  path on this computer for it. */
  hostOnly?: boolean
  refresh: {
    isRefreshing: boolean
    showRefreshSpinner: boolean
    handleRefresh: () => void
  }
  canCollapseAll: boolean
  onCollapseAll: () => void
  showGitIgnoredFilesToggle: boolean
  showGitIgnoredFiles: boolean
  onToggleGitIgnoredFiles: () => void
  compactFolders: boolean
  onCompactFoldersChange: (checked: boolean) => void
  showDotfiles: boolean
  onToggleDotfiles: () => void
  searchOpen: boolean
  hasActiveSearchFilters: boolean
  searchRegionId?: string
  searchToggleRef?: React.Ref<HTMLButtonElement>
  onToggleSearch: () => void
  sortOrder: FileExplorerSortOrder
  onChangeSortOrder: (next: FileExplorerSortOrder) => void
}

function formatOpenInAppLabel(appName: string): string {
  return translate(
    'auto.components.right.sidebar.FileExplorerToolbar.openInApp',
    'Open in {{app}}',
    {
      app: appName
    }
  )
}

export function FileExplorerToolbar({
  repoName,
  worktreePath,
  hostOnly = false,
  connectionId,
  runtimeEnvironmentId,
  ownerUnresolved,
  workspaceId,
  refresh,
  canCollapseAll,
  onCollapseAll,
  showGitIgnoredFilesToggle,
  showGitIgnoredFiles,
  onToggleGitIgnoredFiles,
  compactFolders,
  onCompactFoldersChange,
  showDotfiles,
  onToggleDotfiles,
  searchOpen,
  hasActiveSearchFilters,
  searchRegionId,
  searchToggleRef,
  onToggleSearch,
  sortOrder,
  onChangeSortOrder
}: FileExplorerToolbarProps): React.JSX.Element {
  const t = useTranslate()
  const toggleDotfilesShortcut = useOptionalShortcutLabel('fileExplorer.toggleDotfiles')
  const panelSearchShortcut = useOptionalShortcutLabel('page.search')
  const globalSearchShortcut = useOptionalShortcutLabel('sidebar.search.toggle')
  const searchShortcuts = [panelSearchShortcut, globalSearchShortcut].filter(
    (label, index, all): label is string => Boolean(label) && all.indexOf(label) === index
  )
  const searchLabel = t('auto.components.right.sidebar.SearchQueryRow.queryLabel', 'Search files')
  const timeSort = isTimeSortBy(sortOrder.by)
  const hasCustomSort = !isDefaultFileExplorerSortOrder(sortOrder)
  const sortByLabel =
    sortOrder.by === 'modified'
      ? t('fileExplorer.sort.byModified', 'Date Modified')
      : sortOrder.by === 'created'
        ? t('fileExplorer.sort.byCreated', 'Date Created')
        : sortOrder.by === 'type'
          ? t('fileExplorer.sort.byType', 'Type')
          : t('fileExplorer.sort.byName', 'Name')
  const sortDirectionLabel = timeSort
    ? sortOrder.direction === 'desc'
      ? t('fileExplorer.sort.newestFirst', 'Newest First')
      : t('fileExplorer.sort.oldestFirst', 'Oldest First')
    : sortOrder.direction === 'asc'
      ? t('fileExplorer.sort.ascending', 'Ascending (A–Z)')
      : t('fileExplorer.sort.descending', 'Descending (Z–A)')
  const sortTooltip = t('fileExplorer.sort.tooltip', 'Sort: {{by}} ({{direction}})', {
    by: sortByLabel,
    direction: sortDirectionLabel
  })
  const handleSelectSortBy = (value: string): void => {
    if (!isFileExplorerSortBy(value)) {
      return
    }
    onChangeSortOrder({
      ...sortOrder,
      by: value,
      direction: value === sortOrder.by ? sortOrder.direction : defaultDirectionForSortBy(value)
    })
  }
  const handleSelectDirection = (value: string): void => {
    if (!isFileExplorerSortDirection(value)) {
      return
    }
    onChangeSortOrder({
      ...sortOrder,
      direction: value
    })
  }
  return (
    <div data-explorer-toolbar="" className="flex h-7 min-h-7 items-center gap-1.5 px-2">
      <span
        className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
        title={repoName}
      >
        {repoName}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={searchToggleRef}
            type="button"
            variant="ghost-muted-disclosure"
            size="icon-xs"
            data-explorer-search-toggle=""
            className="relative"
            aria-label={searchLabel}
            aria-expanded={searchOpen}
            aria-controls={searchRegionId}
            onClick={onToggleSearch}
          >
            <Search className="size-3" />
            {!searchOpen && hasActiveSearchFilters ? (
              <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-foreground" />
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {searchShortcuts.length > 0
            ? `${searchLabel} (${searchShortcuts.join(' / ')})`
            : searchLabel}
        </TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                data-explorer-sort-trigger=""
                className="relative"
                aria-label={sortTooltip}
              >
                <ArrowUpDown className="size-3" />
                {hasCustomSort ? (
                  <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-foreground" />
                ) : null}
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {sortTooltip}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="min-w-[12rem]">
          <DropdownMenuLabel>{t('fileExplorer.sort.sortByLabel', 'Sort by')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sortOrder.by} onValueChange={handleSelectSortBy}>
            <DropdownMenuRadioItem value="name" indicator="check">
              {t('fileExplorer.sort.byName', 'Name')}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="modified" indicator="check">
              {t('fileExplorer.sort.byModified', 'Date Modified')}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="created" indicator="check">
              {t('fileExplorer.sort.byCreated', 'Date Created')}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="type" indicator="check">
              {t('fileExplorer.sort.byType', 'Type')}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('fileExplorer.sort.orderLabel', 'Order')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sortOrder.direction} onValueChange={handleSelectDirection}>
            {timeSort ? (
              <>
                <DropdownMenuRadioItem value="desc" indicator="check">
                  {t('fileExplorer.sort.newestFirst', 'Newest First')}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="asc" indicator="check">
                  {t('fileExplorer.sort.oldestFirst', 'Oldest First')}
                </DropdownMenuRadioItem>
              </>
            ) : (
              <>
                <DropdownMenuRadioItem value="asc" indicator="check">
                  {t('fileExplorer.sort.ascending', 'Ascending (A–Z)')}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="desc" indicator="check">
                  {t('fileExplorer.sort.descending', 'Descending (Z–A)')}
                </DropdownMenuRadioItem>
              </>
            )}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={sortOrder.foldersFirst}
            onCheckedChange={(checked) =>
              onChangeSortOrder({ ...sortOrder, foldersFirst: checked === true })
            }
          >
            {t('fileExplorer.sort.foldersFirst', 'Keep Folders on Top')}
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className={cn(
              'text-muted-foreground hover:text-foreground',
              !canCollapseAll && 'cursor-not-allowed opacity-50'
            )}
            aria-label={t(
              'auto.components.right.sidebar.FileExplorerToolbar.6026b16950',
              'Collapse All'
            )}
            aria-disabled={!canCollapseAll}
            // Native disabled buttons suppress Radix tooltip triggers in Chromium.
            onClick={(event) => {
              if (!canCollapseAll) {
                event.preventDefault()
                return
              }
              onCollapseAll()
            }}
          >
            <ListCollapse className="size-3" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {t('auto.components.right.sidebar.FileExplorerToolbar.6026b16950', 'Collapse All')}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground hover:text-foreground"
            aria-label={t(
              'auto.components.right.sidebar.FileExplorerToolbar.d95e30fe28',
              'Refresh Explorer'
            )}
            disabled={refresh.isRefreshing}
            onClick={refresh.handleRefresh}
          >
            {refresh.showRefreshSpinner ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {t('auto.components.right.sidebar.FileExplorerToolbar.d95e30fe28', 'Refresh Explorer')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground hover:text-foreground"
                aria-label={t(
                  'auto.components.right.sidebar.FileExplorerToolbar.31b4c3195d',
                  'More Explorer Actions'
                )}
              >
                <Ellipsis className="size-3" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t(
              'auto.components.right.sidebar.FileExplorerToolbar.31b4c3195d',
              'More Explorer Actions'
            )}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="min-w-[12rem]">
          <DropdownMenuCheckboxItem
            checked={compactFolders}
            onCheckedChange={onCompactFoldersChange}
          >
            {t(
              'auto.components.right.sidebar.FileExplorerToolbar.compactFolders',
              'Compact Folders'
            )}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={showDotfiles} onCheckedChange={onToggleDotfiles}>
            {t('auto.components.right.sidebar.FileExplorerToolbar.78f133232c', 'Show Dotfiles')}
            {toggleDotfilesShortcut ? (
              <DropdownMenuShortcut>{toggleDotfilesShortcut}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuCheckboxItem>
          {showGitIgnoredFilesToggle ? (
            <DropdownMenuCheckboxItem
              checked={showGitIgnoredFiles}
              onCheckedChange={onToggleGitIgnoredFiles}
            >
              {t(
                'auto.components.right.sidebar.FileExplorerToolbar.d238264654',
                'Show Git Ignored Files'
              )}
            </DropdownMenuCheckboxItem>
          ) : null}
          {hostOnly ? null : (
            <>
              <DropdownMenuSeparator />
              <WorktreeOpenInMenuItems
                worktreePath={worktreePath}
                connectionId={connectionId}
                runtimeEnvironmentId={runtimeEnvironmentId}
                ownerUnresolved={ownerUnresolved}
                workspace={workspaceId ? { workspaceId } : null}
                formatLabel={formatOpenInAppLabel}
              />
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
