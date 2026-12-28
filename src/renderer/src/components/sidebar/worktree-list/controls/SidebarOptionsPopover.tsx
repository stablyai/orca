import React, { useCallback, useState } from 'react'
import { ListFilter, Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SidebarSectionsSubmenu } from '../../SidebarSectionMenus'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'

/** Row icons and chevrons sit behind the labels they accompany. */
const QUIET_ROW_ICONS =
  '[&_[data-slot=dropdown-menu-sub-trigger]>svg]:text-muted-foreground [&_[data-slot=dropdown-menu-sub-trigger]>svg]:opacity-60'

/** Keeps a section's last row, highlighted, clear of the divider under it. */
const ROOMY_SECTION_END = '[&_[data-slot=dropdown-menu-separator]]:mt-3'

/** A one-off note anchored to the options button; opening the menu dismisses it. */
export type SidebarOptionsHint = {
  open: boolean
  onDismiss: () => void
  content: React.ReactNode
}

/** A sidebar section's options button and the popover it opens. */
export function SidebarOptionsPopover({
  ariaLabel,
  tooltip,
  preserveWorkspaceBoardOpen = false,
  onMenuOpenChange,
  hint,
  children
}: {
  ariaLabel: string
  tooltip: string
  preserveWorkspaceBoardOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
  hint?: SidebarOptionsHint
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const unified = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && settings?.experimentalUnifiedSidebar === true
  )
  const hasOpened = useLatchedOpen(open)
  const hintOpen = hint?.open === true
  const dismissHint = hint?.onDismiss
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        dismissHint?.()
      }
      setOpen(next)
      onMenuOpenChange?.(next)
    },
    [dismissHint, onMenuOpenChange]
  )
  const preserveOpen = preserveWorkspaceBoardOpen ? '' : undefined
  return (
    <Popover
      open={hintOpen}
      onOpenChange={(next) => {
        if (!next) {
          dismissHint?.()
        }
      }}
    >
      <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <PopoverAnchor asChild>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  type="button"
                  aria-label={ariaLabel}
                  data-workspace-board-preserve-open={preserveOpen}
                >
                  {unified ? (
                    <Settings2 className="size-3.5" />
                  ) : (
                    <ListFilter className="size-3.5" strokeWidth={2.25} />
                  )}
                </Button>
              </PopoverAnchor>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {tooltip}
          </TooltipContent>
        </Tooltip>
        {hasOpened ? (
          <DropdownMenuContent
            side="right"
            align="start"
            sideOffset={8}
            density={unified ? 'comfortable' : 'default'}
            className={
              unified
                ? cn(
                    'w-72 [&>[data-slot=dropdown-menu-label]]:px-2 [&>[data-slot=dropdown-menu-label]]:pb-1.5',
                    QUIET_ROW_ICONS,
                    ROOMY_SECTION_END
                  )
                : 'w-72 pb-2'
            }
            data-workspace-board-preserve-open={preserveOpen}
          >
            {children}
            <SidebarSectionsSubmenu quietIcons={unified} />
          </DropdownMenuContent>
        ) : null}
      </DropdownMenu>
      {hintOpen ? hint?.content : null}
    </Popover>
  )
}
