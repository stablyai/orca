import type React from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WorktreeJumpPalette } from '@/components/worktree-jump/worktree-jump-palette-preload'
import { useTranslate } from '@/i18n/use-translate'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openWorkspaceCreationComposerWithTourHandoff } from '../../contextual-tours/workspace-creation-tour-handoff'
import { UnifiedNewButton } from './UnifiedNewButton'

/** The unified sidebar's first row: the app's name opens the start page, with Search and New on the right. */
export function UnifiedSidebarTopRow({
  searchLabel
}: {
  /** What Search covers, for screen readers. */
  searchLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const searchShortcut = useAppStoreKey('keybindings', (keybindings) =>
    formatOptionalPrimaryShortcutLabel('worktree.palette', keybindings)
  )
  return (
    <div className="flex h-8 min-w-0 items-center gap-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            className="mr-auto px-2 font-semibold"
            data-workspace-board-preserve-open=""
            {...keepPaneFocusPressProps}
            onClick={() => openWorkspaceCreationComposerWithTourHandoff()}
          >
            {t('auto.App.5096cbbc86', 'Orca')}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t('threads.home', 'Home')}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-worktree-sidebar-foreground/88"
            type="button"
            aria-label={searchLabel}
            onClick={() => appStoreActions.openModal('worktree-palette')}
            onPointerEnter={WorktreeJumpPalette.preload}
            onFocus={WorktreeJumpPalette.preload}
          >
            <Search className="size-3" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t('common.search', 'Search')}
          {searchShortcut ? (
            <span className="ml-1.5 text-background/60">{searchShortcut}</span>
          ) : null}
        </TooltipContent>
      </Tooltip>
      <UnifiedNewButton />
    </div>
  )
}
