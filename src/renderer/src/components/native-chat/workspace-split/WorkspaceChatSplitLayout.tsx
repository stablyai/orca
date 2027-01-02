import {
  useCallback,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type CSSProperties,
  type RefObject
} from 'react'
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
import { useDroppable } from '@dnd-kit/core'
import { ChatGrip, ChatPaneReorder, moveChat } from './ChatPaneReorder'
import { ChatLayoutMenu } from './ChatLayoutMenu'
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
import { useElementSize } from '@/hooks/use-element-size'
import { fitChatGrid } from './chat-grid-fit'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { cn } from '@/lib/class-names'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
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
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { useWorkspaceChatSplitStore, type WorkspaceChatSplit } from './workspace-chat-split'
import {
  focusWorkspaceChatSplitPane,
  removeWorkspaceChatSplitPane
} from './workspace-chat-split-actions'

function useChatSplitActions(
  entry: ShownNativeChatSurfaceEntry,
  split: WorkspaceChatSplit,
  focusAfterRemovalRef: RefObject<string | null>
) {
  const toggleButton = useRef<HTMLButtonElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const restoring = useRef(false)
  useLayoutEffect(() => {
    if (focusAfterRemovalRef.current && focusAfterRemovalRef.current === entry.anchorGroupId) {
      focusAfterRemovalRef.current = null
      const button = toggleButton.current
      const target = button?.getClientRects().length ? button : menuButton.current
      target?.focus({ preventScroll: true })
    } else if (restoring.current && !split.expanded) {
      restoring.current = false
      // Restoring a narrow pane hides the inline button.
      if (!toggleButton.current?.getClientRects().length) {
        menuButton.current?.focus({ preventScroll: true })
      }
    }
  }, [entry.anchorGroupId, focusAfterRemovalRef, split.expanded, split.panes])
  const toggle = () => {
    if (
      focusWorkspaceChatSplitPane(entry) &&
      useWorkspaceChatSplitStore.getState().split === split
    ) {
      restoring.current = !!split.expanded && isKeyboardOrVirtualFocus()
      useWorkspaceChatSplitStore.setState({ split: { ...split, expanded: !split.expanded } })
    }
  }
  const remove = () => {
    const keyboard = isKeyboardOrVirtualFocus()
    const neighbor = removeWorkspaceChatSplitPane(entry)
    if (keyboard && neighbor) {
      if (split.panes.length === 2) {
        requestNativeChatComposerFocus(neighbor.tab.id)
      } else {
        focusAfterRemovalRef.current = neighbor.anchorGroupId ?? null
      }
    }
  }
  return { toggleButton, menuButton, toggle, remove }
}

function WorkspaceChatSplitPane({
  index,
  columns,
  entry,
  split,
  focusAfterRemovalRef
}: {
  index: number
  columns: number
  entry: ShownNativeChatSurfaceEntry
  split: WorkspaceChatSplit
  focusAfterRemovalRef: RefObject<string | null>
}) {
  const t = useTranslate()
  const { setNodeRef, isOver, active } = useDroppable({ id: index + 1, disabled: !!split.expanded })
  const dropping = isOver && active?.id !== index + 1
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
  const { toggleButton, menuButton, toggle, remove } = useChatSplitActions(
    entry,
    split,
    focusAfterRemovalRef
  )
  const actions = [
    { id: 'toggle', icon: ExpandIcon, label: expandLabel, run: toggle },
    { id: 'remove', icon: X, label: removeLabel, run: remove }
  ]
  return (
    <section
      ref={setNodeRef}
      className="@container/chat-pane flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
    >
      <div
        data-inactive-chat-header={entry.isFocusedGroup ? undefined : ''}
        className={cn(
          'relative flex shrink-0 items-center justify-center border-b p-1',
          entry.isFocusedGroup && 'bg-accent'
        )}
      >
        {dropping && (
          <span className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-accent text-xs font-medium text-accent-foreground ring-2 ring-inset ring-ring">
            <span className="@max-[10rem]/chat-pane:hidden">
              {t('workspaceChatSplit.drop', 'Move to position {{position}}', {
                position: index + 1
              })}
            </span>
            <span className="@min-[10rem]/chat-pane:hidden">{index + 1}</span>
          </span>
        )}
        {!split.expanded && (
          <ChatGrip columns={columns} split={split} index={index} name={identity} />
        )}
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
              <TruncatedSidebarLabel
                text={hostName}
                className="ml-auto @max-[10rem]/chat-pane:hidden"
                tooltipSide="top"
                tooltipSideOffset={4}
              />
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
                  className="h-8.5 @max-[5rem]/chat-pane:min-w-0 @max-[5rem]/chat-pane:flex-1 @min-[10rem]/chat-pane:hidden"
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
            data-inactive-chat-header={entry.isFocusedGroup ? undefined : ''}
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
            {!split.expanded && (
              <>
                <DropdownMenuItem
                  disabled={index === 0}
                  onSelect={() => moveChat(split, index, index - 1)}
                >
                  {t('workspaceChatSplit.earlier', 'Move chat earlier')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={index === split.panes.length - 1}
                  onSelect={() => moveChat(split, index, index + 1)}
                >
                  {t('workspaceChatSplit.later', 'Move chat later')}
                </DropdownMenuItem>
              </>
            )}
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
  entries,
  className,
  children
}: {
  className: string
  split: WorkspaceChatSplit | null
  entries: readonly ShownNativeChatSurfaceEntry[] | null
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const focusAfterRemovalRef = useRef<string | null>(null)
  const { ref, size } = useElementSize<HTMLDivElement>()
  const grid =
    split && entries ? fitChatGrid(split.layout, split.expanded ? 1 : entries.length, size) : null
  // ResizeObserver misses moves between equal-sized cells when a pane leaves the grid.
  useLayoutEffect(() => {
    for (const { anchorGroupId } of entries ?? []) {
      if (anchorGroupId) {
        refreshTabGroupBodyRect(anchorGroupId)
      }
    }
  }, [entries, grid?.columns])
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
      className={cn(className, 'flex-col')}
      data-workspace-chat-split={grid ? split?.layout : undefined}
    >
      {split && grid && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b bg-background px-2 py-1 text-foreground">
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
          <ChatLayoutMenu split={split} />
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
      )}
      <div
        ref={grid ? ref : undefined}
        className={cn('min-h-0 flex-1', grid && 'scrollbar-sleek overflow-auto')}
      >
        <div
          className="relative h-full"
          style={grid ? { minWidth: grid.minWidth, minHeight: grid.minHeight } : undefined}
        >
          {split && entries && grid && (
            <WorkspaceChatSplitGrid
              key={`${split.layout}:${entries.length}`}
              split={split}
              grid={grid}
              size={size}
            >
              <ChatPaneReorder split={split}>
                {entries.map((entry, index) =>
                  entry.isActive ? (
                    <WorkspaceChatSplitPane
                      key={entry.anchorGroupId}
                      columns={grid.columns}
                      index={index}
                      entry={entry}
                      split={split}
                      focusAfterRemovalRef={focusAfterRemovalRef}
                    />
                  ) : null
                )}
              </ChatPaneReorder>
            </WorkspaceChatSplitGrid>
          )}
          {children}
        </div>
      </div>
    </div>
  )
}
