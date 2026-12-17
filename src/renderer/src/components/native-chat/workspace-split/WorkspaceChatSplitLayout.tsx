import { useCallback, useLayoutEffect, type CSSProperties } from 'react'
import { Columns2, Grid2X2, Rows2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { workspaceRowOwnerKeys } from '@/lib/workspace/ownership/workspace-row-owner-host'
import { cn } from '@/lib/class-names'
import {
  refreshTabGroupBodyRect,
  registerTabGroupBody
} from '@/components/tab-group/retained-pane/tab-group-body-geometry'
import { tabGroupBodyAnchorName } from '@/components/tab-group/retained-pane/tab-group-body-anchor'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import {
  executionHostDisplayLabelKeys,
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
  const workspaceName = useAppStoreFields(
    [
      ...workspaceRowOwnerKeys,
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath'
    ],
    (state) => {
      const workspace = findKnownWorktreeById(state, entry.worktreeId, host?.id)
      const project = workspace
        ? getIndexedReposById(state.repos, workspace.repoId).find(
            (repo) => getRepoExecutionHostId(repo) === entry.owner
          )
        : undefined
      return [project?.displayName, workspace?.displayName || workspace?.branch]
        .filter(Boolean)
        .join(' · ')
    }
  )
  const hostName = useAppStoreFields(executionHostDisplayLabelKeys, (state) =>
    host ? selectExecutionHostDisplayLabel(state, host.id, { t }) : ''
  )
  const anchorId = entry.anchorGroupId!
  const removeLabel = t('workspaceChatSplit.remove', 'Remove chat from split view')
  const buttonVariant = entry.isFocusedGroup ? 'ghost-on-accent' : 'ghost'
  const detailColor =
    !entry.isFocusedGroup && 'text-muted-foreground group-hover/chat:text-accent-foreground'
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
        className={cn(
          'flex shrink-0 items-center border-b p-1',
          entry.isFocusedGroup && 'bg-accent text-accent-foreground'
        )}
      >
        <Button
          variant={buttonVariant}
          size="sm"
          className="group/chat h-auto min-w-0 flex-1 text-left"
          onClick={() => focusWorkspaceChatSplitPane(entry)}
          aria-pressed={entry.isFocusedGroup}
        >
          <span className="flex w-full min-w-0 flex-col gap-0.5">
            <span className="flex w-full min-w-0 items-center gap-2 text-xs">
              <span className="truncate">{workspaceName}</span>
              <span className={cn('ml-auto truncate', detailColor)}>{hostName}</span>
            </span>
            <span className={cn('w-full truncate text-xs', detailColor)}>
              {entry.tab.customLabel || entry.tab.generatedLabel || entry.tab.label}
            </span>
          </span>
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={buttonVariant}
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
  return (
    <div
      className="absolute inset-0 flex min-h-0 flex-col"
      data-workspace-chat-split={split.layout}
    >
      <div className="flex shrink-0 items-center justify-end gap-1 border-b bg-background px-2 py-1 text-foreground">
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
        className="grid min-h-0 flex-1 gap-px bg-border"
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`
        }}
      >
        {entries.map((entry) => (
          <WorkspaceChatSplitPane key={entry.anchorGroupId} entry={entry} />
        ))}
      </div>
    </div>
  )
}
