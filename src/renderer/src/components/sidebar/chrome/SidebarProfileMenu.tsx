import React from 'react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ProfileSwitcherMenuItems } from '@/components/orca-profiles/ProfileSwitcherMenuItems'

/**
 * Profile switcher for the classic sidebar footer, the layout used when the app rail is off. The rail's
 * account menu carries the same rows, but existing profiles default the (experimental) rail off, so
 * without this button most users had no way to reach the switcher at all: the footer's gear opens
 * Settings directly.
 */
export function SidebarProfileMenu(): React.JSX.Element | null {
  const t = useTranslate()
  const multiProfileUi = useAppStore((s) => s.orcaProfilesMultiProfileUi)
  const activeInitials = useAppStore(
    (s) => s.orcaProfiles.find((profile) => profile.id === s.activeOrcaProfileId)?.avatar.initials
  )
  if (!multiProfileUi) {
    return null
  }
  const label = t('orcaProfiles.switcher.menu', 'Profiles')
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label={label}
              className="text-muted-foreground"
            >
              <span
                aria-hidden
                className="flex size-4 items-center justify-center rounded-full bg-foreground/15 text-[9px] font-semibold text-foreground"
              >
                {activeInitials ?? '?'}
              </span>
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-52">
        <ProfileSwitcherMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
