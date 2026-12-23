import type React from 'react'
import { Bell, CircleUserRound, Keyboard, KeyRound, LogOut, Palette, UserRound } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { signOutCopy } from './quibo-sign-out-copy'
import type { QuiboOpenSettings } from './use-quibo-settings-window'

type QuiboPersonalMenuProps = {
  /** The selected computer answers. */
  online: boolean
  settingsActive: boolean
  onOpenSettings: QuiboOpenSettings
  /** Absent where the selected organisation is not saved on this computer. */
  onSignOut?: () => void
}

/** The rail's avatar: the user's own settings pages. */
export function QuiboPersonalMenu({
  online,
  settingsActive,
  onOpenSettings,
  onSignOut
}: QuiboPersonalMenuProps): React.JSX.Element {
  const t = useTranslate()
  const label = online
    ? t('quibo.shell.personalMenu.online', 'You (online)')
    : t('quibo.shell.personalMenu.offline', 'You (offline)')
  const items = [
    {
      pane: 'orca-account',
      icon: <CircleUserRound />,
      label: t('quibo.shell.personalMenu.profile', 'Profile')
    },
    {
      pane: 'appearance',
      icon: <Palette />,
      label: t('quibo.shell.personalMenu.appearance', 'Appearance')
    },
    {
      pane: 'notifications',
      icon: <Bell />,
      label: t('quibo.shell.personalMenu.notifications', 'Notifications')
    },
    {
      pane: 'shortcuts',
      icon: <Keyboard />,
      label: t('quibo.shell.personalMenu.shortcuts', 'Keyboard shortcuts')
    },
    {
      pane: 'accounts',
      icon: <KeyRound />,
      label: t('quibo.shell.personalMenu.accounts', 'AI Provider Accounts')
    }
  ] as const
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="quibo-personal-menu"
              aria-label={label}
              className={`relative flex size-8 items-center justify-center rounded-full border outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:border-foreground data-[state=open]:text-foreground ${
                settingsActive
                  ? 'border-foreground bg-accent text-foreground'
                  : 'border-border bg-muted text-muted-foreground'
              }`}
            >
              <UserRound className="size-4" />
              <span
                className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-tab-bar ${
                  online ? 'bg-status-success' : 'bg-muted-foreground'
                }`}
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="end" sideOffset={8} className="min-w-52">
        {items.map((item) => (
          <DropdownMenuItem
            key={item.pane}
            data-testid={`quibo-personal-${item.pane}`}
            onSelect={() => onOpenSettings(item.pane)}
          >
            {item.icon}
            {item.label}
          </DropdownMenuItem>
        ))}
        {onSignOut ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem data-testid="quibo-personal-sign-out" onSelect={onSignOut}>
              <LogOut />
              {signOutCopy('action')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
