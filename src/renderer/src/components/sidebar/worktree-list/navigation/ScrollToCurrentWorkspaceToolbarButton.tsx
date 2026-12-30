import { Crosshair } from 'lucide-react'
import React from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { useSidebarListTitle } from '../../use-sidebar-list-title'
import { useSidebarRevealUnavailableReason } from '../../sidebar-reveal-target-state'
import type { SidebarRevealNoneReason } from '../../../../../../shared/sidebar-list/sidebar-reveal-target'

function useReasonText(reason: SidebarRevealNoneReason | null): string | null {
  const t = useTranslate()
  const listTitle = useSidebarListTitle(useAppStoreKey('settings', showsThreadListOnly))
  switch (reason) {
    case null:
      return null
    case 'no-workspace':
      return t('sidebar.revealCurrent.noWorkspace', 'Nothing is open')
    case 'full-page-view':
      return t('sidebar.revealCurrent.fullPageView', 'This page has no row in the sidebar')
    case 'archived':
      return t('sidebar.revealCurrent.archived', 'Archived workspaces aren’t listed in the sidebar')
    case 'projects-hidden':
      return t(
        'sidebar.revealCurrent.projectsHidden',
        'Show {{section}} to reveal this workspace',
        {
          section: listTitle
        }
      )
    case 'bots-off':
      return t(
        'sidebar.revealCurrent.botsOff',
        'Bots aren’t shown in the sidebar, so this bot isn’t listed'
      )
    case 'bot-hidden':
      return t('sidebar.revealCurrent.botHidden', 'This bot is paused and hidden by Bot options')
    case 'bot-unpinned':
      return t(
        'sidebar.revealCurrent.botUnpinned',
        'This bot isn’t pinned and is hidden by Pinned only'
      )
  }
}

export type RevealCurrentControl = {
  label: string
  /** Why nothing can be revealed right now; null when the control works. */
  reasonText: string | null
  ariaLabel: string
  tooltip: React.ReactNode
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}

/** Label, off-state reason and action shared by the list footer button and its app rail twin. */
export function useRevealCurrentControl(): RevealCurrentControl {
  const t = useTranslate()
  const reasonText = useReasonText(useSidebarRevealUnavailableReason())
  const label = t('sidebar.revealCurrent.label', 'Reveal current')
  return {
    label,
    reasonText,
    ariaLabel: reasonText === null ? label : `${label}. ${reasonText}`,
    tooltip:
      reasonText === null ? (
        label
      ) : (
        <span className="flex flex-col">
          <span>{label}</span>
          <span className="opacity-75">{reasonText}</span>
        </span>
      ),
    onClick: (event) => {
      if (reasonText !== null) {
        event.preventDefault()
        return
      }
      requestScrollToCurrentWorkspaceReveal()
    }
  }
}

/** Shows what is in front in the sidebar, in the list or in Bots; off, with its reason, when nothing lists it. */
export function ScrollToCurrentWorkspaceToolbarButton(): React.JSX.Element {
  const control = useRevealCurrentControl()
  const unavailable = control.reasonText !== null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* aria-disabled, not disabled: it keeps focus and hover, so its tooltip can say why. */}
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          aria-label={control.ariaLabel}
          aria-disabled={unavailable || undefined}
          onClick={control.onClick}
          className="text-muted-foreground"
          // Off reads as off: no pointer, a dimmed mark; Button's own classes stay its variant's.
          style={unavailable ? { cursor: 'default' } : undefined}
        >
          <Crosshair className={cn('size-3.5', unavailable && 'opacity-50')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {control.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
