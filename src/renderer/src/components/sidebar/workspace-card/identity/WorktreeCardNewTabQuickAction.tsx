import React, { useCallback, useEffect } from 'react'
import { Plus } from 'lucide-react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTabBarCreateMenuShell } from '@/components/tab-bar/create-menu/use-tab-bar-create-menu-shell'
import { warmTabBarNewTabMenu } from '@/components/tab-bar/create-menu/tab-bar-new-tab-menu-preload'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { activateWorktreeForSidebarNewTab } from './sidebar-workspace-new-tab-activation'

const LazySidebarWorktreeNewTabMenuContent = lazyWithPreload(
  () =>
    import('./SidebarWorktreeNewTabMenuContent').then((module) => ({
      default: module.SidebarWorktreeNewTabMenuContent
    })),
  { reloadKey: 'sidebar-worktree-new-tab-menu-content' }
)

export function WorktreeCardNewTabQuickAction({
  card
}: {
  card: WorktreeCardController
}): React.JSX.Element {
  const t = useTranslate()
  const {
    worktree,
    repo,
    isActive,
    activationRowKey,
    onWorktreeCardClick,
    onImmediateActivate,
    onActivate,
    detailsHoverControl
  } = card
  const { setNewTabMenuOpen: reportNewTabMenuOpen } = detailsHoverControl
  const createMenu = useTabBarCreateMenuShell(worktree.id)
  const {
    newTabMenuOpen,
    setNewTabMenuOpen: setCreateMenuOpen,
    clearPendingNewTabMenuFocusOnUnmount
  } = createMenu
  const hasOpened = useLatchedOpen(newTabMenuOpen)

  // Why: the shell also closes the menu itself (window blur, item picks), bypassing onOpenChange.
  useEffect(() => {
    reportNewTabMenuOpen(newTabMenuOpen)
  }, [newTabMenuOpen, reportNewTabMenuOpen])

  useEffect(
    () => () => {
      clearPendingNewTabMenuFocusOnUnmount(null)
      reportNewTabMenuOpen(false)
    },
    [clearPendingNewTabMenuFocusOnUnmount, reportNewTabMenuOpen]
  )

  const warmMenu = useCallback(() => {
    LazySidebarWorktreeNewTabMenuContent.preload()
    warmTabBarNewTabMenu({ worktreeId: worktree.id, showAgentLaunchItems: true })
  }, [worktree.id])

  const handleBeforeCreateTab = useCallback(
    () =>
      activateWorktreeForSidebarNewTab({
        worktree,
        repo,
        activationRowKey,
        onWorktreeCardClick,
        onImmediateActivate,
        onActivate
      }),
    [worktree, repo, activationRowKey, onWorktreeCardClick, onImmediateActivate, onActivate]
  )

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation()
  }, [])

  const handleClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
  }, [])

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation()
    }
  }, [])

  const label = t('auto.components.tab.bar.TabBar.b1a132357f', 'New tab')

  const trigger = (
    <DropdownMenuTrigger asChild>
      <button
        type="button"
        data-workspace-board-preserve-open=""
        data-workspace-new-tab-quick-action=""
        aria-label={label}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onPointerEnter={warmMenu}
        onFocus={warmMenu}
        className={cn(
          'absolute top-1/2 right-1 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-md bg-transparent transition-[color,background-color,opacity]',
          'can-hover:pointer-events-none can-hover:opacity-0',
          'group-hover/worktree-card:pointer-events-auto group-hover/worktree-card:opacity-100',
          'group-focus-within/worktree-card:pointer-events-auto group-focus-within/worktree-card:opacity-100',
          'focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          'data-[state=open]:pointer-events-auto data-[state=open]:opacity-100 data-[state=open]:bg-accent/70 data-[state=open]:text-foreground',
          'text-muted-foreground hover:bg-accent/70 hover:text-foreground'
        )}
      >
        <Plus className="size-3.5" />
      </button>
    </DropdownMenuTrigger>
  )

  return (
    <DropdownMenu open={newTabMenuOpen} onOpenChange={setCreateMenuOpen} modal={false}>
      {newTabMenuOpen ? (
        trigger
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent side="right" sideOffset={8}>
            {label}
          </TooltipContent>
        </Tooltip>
      )}
      {hasOpened ? (
        <React.Suspense fallback={null}>
          <LazySidebarWorktreeNewTabMenuContent
            worktreeId={worktree.id}
            isActive={isActive}
            createMenu={createMenu}
            onBeforeCreateTab={handleBeforeCreateTab}
          />
        </React.Suspense>
      ) : null}
    </DropdownMenu>
  )
}
