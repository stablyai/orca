import React from 'react'
import { Ellipsis, HardDrive, ListCollapse, Loader2, RefreshCw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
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

type FileExplorerToolbarProps = {
  repoName: string
  repoTitle: string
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
  hostMode: {
    active: boolean
    available: boolean
    onToggle: () => void
  }
  searchOpen: boolean
  hasActiveSearchFilters: boolean
  searchRegionId?: string
  searchToggleRef?: React.Ref<HTMLButtonElement>
  onToggleSearch: () => void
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
  repoTitle,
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
  hostMode,
  searchOpen,
  hasActiveSearchFilters,
  searchRegionId,
  searchToggleRef,
  onToggleSearch
}: FileExplorerToolbarProps): React.JSX.Element {
  const t = useTranslate()
  const toggleDotfilesShortcut = useOptionalShortcutLabel('fileExplorer.toggleDotfiles')
  const panelSearchShortcut = useOptionalShortcutLabel('page.search')
  const globalSearchShortcut = useOptionalShortcutLabel('sidebar.search.toggle')
  const searchShortcuts = [panelSearchShortcut, globalSearchShortcut].filter(
    (label, index, all): label is string => Boolean(label) && all.indexOf(label) === index
  )
  const searchLabel = t('auto.components.right.sidebar.SearchQueryRow.queryLabel', 'Search files')
  const hostModeLabel = hostMode.active
    ? t('fileExplorer.host.returnToProject', 'Return to workspace root')
    : hostMode.available
      ? t('fileExplorer.host.enter', 'Browse host filesystem')
      : t('fileExplorer.host.unavailable', 'Host browsing is not available for this workspace')
  const canToggleHostMode = hostMode.active || hostMode.available
  return (
    <div data-explorer-toolbar="" className="flex h-7 min-h-7 items-center gap-1.5 px-2">
      <span
        className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
        title={repoTitle}
      >
        {repoName}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* Why: disabled buttons swallow pointer events, so the span carries the tooltip. */}
          <span className="inline-flex">
            <Button
              type="button"
              variant={hostMode.active ? 'secondary' : 'ghost-muted'}
              size="icon-xs"
              aria-label={hostModeLabel}
              aria-pressed={hostMode.active}
              disabled={!canToggleHostMode}
              onClick={hostMode.onToggle}
            >
              <HardDrive className="size-3" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {hostModeLabel}
        </TooltipContent>
      </Tooltip>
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
            disabled={refresh.isRefreshing || hostMode.active}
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
