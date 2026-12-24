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
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
      <span
        className={cn(
          'min-w-0 @max-[416px]/shortcut-row:basis-full',
          isDisabled ? 'text-muted-foreground' : 'text-foreground'
        )}
      >
        <TruncatedSidebarLabel
          variant="shortcutTitle"
          text={title}
          checkVerticalTruncation
          tooltipSide="top"
          tooltipSideOffset={4}
        />
      </span>
      {modified && !clearOnly ? (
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
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="compactSubtle">
              <Terminal className="size-3" />
              {terminalStatus.label}
            </Badge>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {terminalStatus.description}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  )
}
