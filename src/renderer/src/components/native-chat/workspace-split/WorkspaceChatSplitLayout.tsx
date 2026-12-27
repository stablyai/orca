import { useCallback, useLayoutEffect, type CSSProperties } from 'react'
import { Columns2, Grid2X2, Rows2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TruncatedSidebarLabel } from '@/components/ui/truncated-sidebar-label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { cn } from '@/lib/class-names'
import {
  refreshTabGroupBodyRect,
  registerTabGroupBody
} from '@/components/tab-group/retained-pane/tab-group-body-geometry'
import { tabGroupBodyAnchorName } from '@/components/tab-group/retained-pane/tab-group-body-anchor'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import { isExecutionHostForWorktree } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { findRepoOfWorktree } from '@/store/repos/repo-host-identity'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import type { ShownNativeChatSurfaceEntry } from '../pane/routing/native-chat-surface-slots'
import { useWorkspaceChatSplitStore, type WorkspaceChatSplit } from './workspace-chat-split'
import {
  focusWorkspaceChatSplitPane,
  removeWorkspaceChatSplitPane
} from './workspace-chat-split-actions'

function WorkspaceChatSplitPane({ entry }: { entry: ShownNativeChatSurfaceEntry }) {
  const t = useTranslate()
  const host = parseExecutionHostId(entry.owner)
  const workspace = useAppStoreFields(
    [
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'folderWorkspaces',
      'floatingWorkspacePath',
      'repos',
      'projectGroups',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId'
    ],
    (state) => selectKnownWorktreeById(state, entry.worktreeId, host?.id)
  )
  const projectName = useAppStoreFields(['repos', 'worktreesByRepo'], (state) => {
    if (!workspace || !host) {
      return undefined
    }
    const repos = getIndexedReposById(state.repos, workspace.repoId)
    if (host.kind !== 'runtime' || !workspace.runtimeOwnerEnvironmentId) {
      return repos.find((repo) => getRepoExecutionHostId(repo) === host.id)?.displayName
    }
    const project = findRepoOfWorktree(repos, workspace)
    const ssh = parseExecutionHostId(workspace.hostId)
    if (
      project ||
      ssh?.kind !== 'ssh' ||
      !isExecutionHostForWorktree(state, entry.worktreeId, host.id, ssh.id)
    ) {
      return project?.displayName
    }
    return repos.find((repo) => getRepoExecutionHostId(repo) === ssh.id)?.displayName
  })
  const workspaceName = [projectName, workspace?.displayName || workspace?.branch]
    .filter(Boolean)
    .join(' · ')
  const hostName = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    host ? selectExecutionHostDisplayLabel(state, host.id, { t }) : ''
  )
  const anchorId = entry.anchorGroupId!
  const removeLabel = t('workspaceChatSplit.remove', 'Remove chat from split view')
  const setBodyRef = useCallback(
    (node: HTMLDivElement | null) => (node ? registerTabGroupBody(anchorId, node) : undefined),
    [anchorId]
  )
  const bodyStyle: CSSProperties & { anchorName: string } = {
    anchorName: tabGroupBodyAnchorName(anchorId)
  }
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <div
        data-inactive-chat-header={entry.isFocusedGroup ? undefined : ''}
        className={cn(
          'flex shrink-0 items-center border-b p-1',
          entry.isFocusedGroup && 'bg-accent'
        )}
      >
        <Button
          variant="ghost"
          size="xs"
          className="h-auto min-w-0 flex-1 text-left"
          onClick={() => focusWorkspaceChatSplitPane(entry)}
          aria-pressed={entry.isFocusedGroup}
        >
          <span className="flex w-full min-w-0 flex-col gap-0.5">
            <span className="flex w-full min-w-0 items-center gap-2 text-xs">
              <TruncatedSidebarLabel text={workspaceName} tooltipSide="top" tooltipSideOffset={4} />
              <TruncatedSidebarLabel
                text={hostName}
                className="ml-auto text-muted-foreground"
                tooltipSide="top"
                tooltipSideOffset={4}
              />
            </span>
            <span className="w-full truncate text-xs text-muted-foreground">
              {entry.tab.customLabel || entry.tab.generatedLabel || entry.tab.label}
            </span>
          </span>
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={removeLabel}
              onClick={() => removeWorkspaceChatSplitPane(entry)}
            >
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {removeLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <div ref={setBodyRef} className="min-h-0 flex-1" style={bodyStyle} />
    </section>
  )
}

export function WorkspaceChatSplitLayout({
  split,
  entries
}: {
  split: WorkspaceChatSplit
  entries: readonly ShownNativeChatSurfaceEntry[]
}): React.JSX.Element {
  const t = useTranslate()
  // ResizeObserver misses moves between equal-sized cells when a pane leaves the grid.
  useLayoutEffect(() => {
    for (const { anchorGroupId } of entries) {
      if (anchorGroupId) {
        refreshTabGroupBodyRect(anchorGroupId)
      }
    }
  }, [entries])
  const actions = [
    {
      label: t('workspaceChatSplit.sideBySide', 'Show chats side by side'),
      icon: Columns2,
      layout: 'horizontal' as const
    },
    {
      label: t('workspaceChatSplit.stacked', 'Stack chats vertically'),
      icon: Rows2,
      layout: 'vertical' as const
    },
    {
      label: t('workspaceChatSplit.grid', 'Arrange chats in a grid'),
      icon: Grid2X2,
      layout: 'grid' as const
    }
  ]
  const closeLabel = t('workspaceChatSplit.close', 'Close split view')
  const columns =
    split.layout === 'horizontal'
      ? entries.length
      : split.layout === 'vertical'
        ? 1
        : Math.ceil(Math.sqrt(entries.length))
  const rows = Math.ceil(entries.length / columns)
  const emptyCells = columns * rows - entries.length
  return (
    <div
      className="absolute inset-0 flex min-h-0 flex-col"
      data-workspace-chat-split={split.layout}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b bg-background px-2 py-1 text-foreground">
        {actions.map(({ label, icon: Icon, layout }) => (
          <Tooltip key={layout}>
            <TooltipTrigger asChild>
              <Button
                variant={split.layout === layout ? 'secondary' : 'ghost'}
                size="icon-xs"
                aria-label={label}
                aria-pressed={split.layout === layout}
                onClick={() => useWorkspaceChatSplitStore.setState({ split: { ...split, layout } })}
              >
                <Icon />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {label}
            </TooltipContent>
          </Tooltip>
        ))}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={closeLabel}
              onClick={() => useWorkspaceChatSplitStore.setState({ split: null })}
            >
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <div
        className="grid min-h-0 flex-1 gap-px bg-[var(--split-divider-setting,var(--split-divider))]"
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`
        }}
      >
        {entries.map((entry) => (
          <WorkspaceChatSplitPane key={entry.anchorGroupId} entry={entry} />
        ))}
        {emptyCells > 0 && (
          <div
            aria-hidden="true"
            className="bg-background"
            style={{ gridColumn: `span ${emptyCells}` }}
          />
        )}
      </div>
    </div>
  )
}
