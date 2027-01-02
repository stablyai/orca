import React from 'react'
import { Terminal } from 'lucide-react'
import { cn } from '../../../lib/class-names'
import { Badge } from '../../ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { TruncatedSidebarLabel } from '../../ui/truncated-sidebar-label'
import type { ShortcutTerminalStatus } from './shortcut-terminal-status'
import { useTranslate } from '@/i18n/use-translate'

type ShortcutRowTitleProps = {
  title: string
  modified: boolean
  isDisabled: boolean
  clearOnly: boolean
  dashboardOffStatusId: string
  dashboardOffLabel: string
  terminalStatus?: ShortcutTerminalStatus
}

export function ShortcutRowTitle({
  title,
  modified,
  isDisabled,
  clearOnly,
  dashboardOffStatusId,
  dashboardOffLabel,
  terminalStatus
}: ShortcutRowTitleProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="relative flex min-w-0 flex-[1_1_8rem] flex-wrap items-center gap-x-2 gap-y-1">
      <span className={cn('min-w-0', isDisabled ? 'text-muted-foreground' : 'text-foreground')}>
        <TruncatedSidebarLabel
          variant="shortcutTitle"
          text={title}
          checkVerticalTruncation
          tooltipSide="top"
          tooltipSideOffset={4}
        />
      </span>
      {modified && !clearOnly && !isDisabled ? (
        <Badge variant="compactOutline">
          {t('auto.components.settings.ShortcutCommandBlock.287e07ddde', 'Modified')}
        </Badge>
      ) : null}
      {clearOnly ? (
        <span id={dashboardOffStatusId} className="text-2xs leading-4 text-muted-foreground">
          {dashboardOffLabel}
        </span>
      ) : null}
      {isDisabled ? (
        <Badge variant="compactMuted">
          {t('auto.components.settings.ShortcutCommandBlock.3c83cd7d1c', 'Disabled')}
        </Badge>
      ) : null}
      {terminalStatus ? (
        <>
          <span className="sr-only text-2xs text-muted-foreground group-focus-within/shortcut:not-sr-only">
            {terminalStatus.label}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="absolute -left-4 text-muted-foreground transition-opacity can-hover:opacity-0 group-hover/shortcut:opacity-100 group-focus-within/shortcut:opacity-100">
                <Terminal className="size-3" />
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {terminalStatus.label} · {terminalStatus.description}
            </TooltipContent>
          </Tooltip>
        </>
      ) : null}
    </div>
  )
}
