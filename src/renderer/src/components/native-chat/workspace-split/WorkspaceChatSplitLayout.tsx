import { useCallback, useLayoutEffect, useRef, type CSSProperties } from 'react'
import {
  Columns2,
  Ellipsis,
  Grid2X2,
  Maximize2,
  Minimize2,
  RotateCcw,
  Rows2,
  X
} from 'lucide-react'
import { WorkspaceChatSplitGrid } from './WorkspaceChatSplitGrid'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { TruncatedSidebarLabel } from '@/components/ui/truncated-sidebar-label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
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
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type { ShownNativeChatSurfaceEntry } from '../pane/routing/native-chat-surface-slots'
import { useWorkspaceChatSplitStore, type WorkspaceChatSplit } from './workspace-chat-split'
import {
  focusWorkspaceChatSplitPane,
  removeWorkspaceChatSplitPane
} from './workspace-chat-split-actions'

function useChatSplitToggle(entry: ShownNativeChatSurfaceEntry, split: WorkspaceChatSplit) {
  const toggleButton = useRef<HTMLButtonElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const restoring = useRef(false)
  useLayoutEffect(() => {
    if (restoring.current && !split.expanded) {
      restoring.current = false
      // Restoring a narrow pane hides the inline button.
      if (!toggleButton.current?.getClientRects().length) {
        menuButton.current?.focus({ preventScroll: true })
      }
    }
  }, [split.expanded])
  const toggle = () => {
    focusWorkspaceChatSplitPane(entry)
    if (useWorkspaceChatSplitStore.getState().split === split) {
      restoring.current = !!split.expanded && isKeyboardOrVirtualFocus()
      useWorkspaceChatSplitStore.setState({ split: { ...split, expanded: !split.expanded } })
    }
  }
  return { toggleButton, menuButton, toggle }
}

function WorkspaceChatSplitPane({
  entry,
  split
}: {
  entry: ShownNativeChatSurfaceEntry
  split: WorkspaceChatSplit
}) {
  const t = useTranslate()
  const workspaceName = useAppStore((state) => {
    const workspace = state.getKnownWorktreeById(
      entry.worktreeId,
      parseExecutionHostId(entry.owner)?.id
    )
    const project = workspace
      ? getIndexedReposById(state.repos, workspace.repoId).find(
          (repo) => getRepoExecutionHostId(repo) === entry.owner
        )
      : undefined
    return [project?.displayName, workspace?.displayName || workspace?.branch]
      .filter(Boolean)
      .join(' · ')
  })
  const hostName = useAppStore((state) => {
    const host = parseExecutionHostId(entry.owner)
    return host ? selectExecutionHostDisplayLabel(state, host.id, { t }) : ''
  })
  const anchorId = entry.anchorGroupId!
  const ExpandIcon = split.expanded ? Minimize2 : Maximize2
  const expandLabel = split.expanded
    ? t('workspaceChatSplit.restore', 'Restore split layout')
    : t('workspaceChatSplit.expand', 'Expand chat')
  const removeLabel = t('workspaceChatSplit.remove', 'Remove chat from split view')
  const setBodyRef = useCallback(
    (node: HTMLDivElement | null) => (node ? registerTabGroupBody(anchorId, node) : undefined),
    [anchorId]
  )
  const bodyStyle: CSSProperties & { anchorName: string } = {
    anchorName: tabGroupBodyAnchorName(anchorId)
  }
  const chatName = entry.tab.customLabel || entry.tab.generatedLabel || entry.tab.label
  const identity = [workspaceName, hostName, chatName].filter(Boolean).join(' · ')
  const menuLabel = t('workspaceChatSplit.actions', 'Chat actions for {{name}}', { name: identity })
  const { toggleButton, menuButton, toggle } = useChatSplitToggle(entry, split)
  const actions = [
    { id: 'toggle', icon: ExpandIcon, label: expandLabel, run: toggle },
    { id: 'remove', icon: X, label: removeLabel, run: () => removeWorkspaceChatSplitPane(entry) }
  ]
  return (
    <section className="@container/chat-pane flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <div
        className={cn(
          'flex shrink-0 items-center justify-center border-b p-1',
          entry.isFocusedGroup && 'bg-accent'
        )}
      >
        <Button
          variant="ghost"
          size="xs"
          className="h-auto min-w-0 flex-1 text-left @max-[5rem]/chat-pane:hidden"
          aria-label={identity}
          onClick={() => focusWorkspaceChatSplitPane(entry)}
          aria-pressed={entry.isFocusedGroup}
        >
          <span className="flex w-full min-w-0 flex-col gap-0.5">
            <span className="flex w-full min-w-0 items-center gap-2 text-xs">
              <TruncatedSidebarLabel text={workspaceName} tooltipSide="top" tooltipSideOffset={4} />
              <span className="ml-auto truncate text-muted-foreground @max-[10rem]/chat-pane:hidden">
                {hostName}
              </span>
            </span>
            <span className="w-full truncate text-xs text-muted-foreground">{chatName}</span>
          </span>
        </Button>
        <div className="flex @max-[10rem]/chat-pane:hidden">
          {actions.map(({ id, icon: Icon, label, run }) => (
            <Tooltip key={id}>
              <TooltipTrigger asChild>
                <Button
                  ref={id === 'toggle' ? toggleButton : undefined}
                  variant="ghost"
                  size="icon-xs"
                  aria-label={label}
                  onClick={run}
                >
                  <Icon />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {label}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={menuButton}
                  variant="ghost"
                  size="icon-xs"
                  className="h-8.5 @max-[5rem]/chat-pane:w-full @min-[10rem]/chat-pane:hidden"
                  aria-label={menuLabel}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4} className="max-w-80 break-words">
              {menuLabel}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            align="end"
            className="max-w-80"
            onCloseAutoFocus={(event) => {
              // Expanding from the menu hides its trigger. Wait for the menu to release focus.
              const button = toggleButton.current
              if (isKeyboardOrVirtualFocus() && button?.getClientRects().length) {
                event.preventDefault()
                button.focus({ preventScroll: true })
              }
            }}
          >
            <DropdownMenuItem onSelect={() => focusWorkspaceChatSplitPane(entry)}>
              <span className="min-w-0 whitespace-normal break-words">{identity}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {actions.map(({ id, icon: Icon, label, run }) => (
              <DropdownMenuItem key={id} onSelect={run}>
                <Icon />
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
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
  const resetLabel = t('workspaceChatSplit.reset', 'Reset chat sizes')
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
                variant={!split.expanded && split.layout === layout ? 'secondary' : 'ghost'}
                size="icon-xs"
                aria-label={label}
                aria-pressed={!split.expanded && split.layout === layout}
                onClick={() => {
                  if (layout !== split.layout) {
                    useWorkspaceChatSplitStore.setState({ split: { panes: split.panes, layout } })
                  } else if (split.expanded) {
                    useWorkspaceChatSplitStore.setState({ split: { ...split, expanded: false } })
                  }
                }}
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
              aria-label={resetLabel}
              disabled={split.expanded || !split.dividers}
              onClick={() =>
                useWorkspaceChatSplitStore.setState({
                  split: { panes: split.panes, layout: split.layout }
                })
              }
            >
              <RotateCcw />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {resetLabel}
          </TooltipContent>
        </Tooltip>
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
      <WorkspaceChatSplitGrid key={`${split.layout}:${entries.length}`} split={split}>
        {entries.map((entry) =>
          entry.isActive ? (
            <WorkspaceChatSplitPane key={entry.anchorGroupId} entry={entry} split={split} />
          ) : null
        )}
      </WorkspaceChatSplitGrid>
    </div>
  )
}
