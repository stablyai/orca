import { CircleUserRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ClaudeStatusSwitchGroup } from '../../components/status-bar/accounts/status-bar-runtime-targets'

export type AccountLaunchTarget = ClaudeStatusSwitchGroup['targets'][number]

export function TitlebarAccountLaunchItems({
  targets,
  disabled,
  onOpen,
  onLaunch
}: {
  targets: AccountLaunchTarget[]
  disabled: boolean
  onOpen: () => void
  onLaunch: (accountId: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('components.titlebarAccountLaunch.title', 'New Claude session on account')
  return (
    <DropdownMenu onOpenChange={(open) => open && onOpen()}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button className="titlebar-icon-button" aria-label={title} disabled={disabled}>
              <CircleUserRound size={14} />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {title}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>{title}</DropdownMenuLabel>
        {targets.map((target) => (
          <DropdownMenuItem
            key={target.id ?? 'system-default'}
            disabled={target.disabled}
            onSelect={() => onLaunch(target.id)}
          >
            <div className="min-w-0">
              <div className="truncate">{target.label}</div>
              {target.detail ? (
                <div className="truncate text-xs text-muted-foreground">{target.detail}</div>
              ) : null}
            </div>
            {target.active ? (
              <span className="ml-auto pl-2 text-xs text-muted-foreground">
                {t('components.titlebarAccountLaunch.current', 'Current')}
              </span>
            ) : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {t(
            'components.titlebarAccountLaunch.note',
            'The chosen account becomes the current one.'
          )}
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
