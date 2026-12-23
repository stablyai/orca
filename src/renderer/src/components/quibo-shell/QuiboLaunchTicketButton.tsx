import type React from 'react'
import { LoaderCircle, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboEngineTicket } from '../../../../shared/quibo/control-room-types'

// The engine's name for a queued ticket is 'waiting'.
const LAUNCHABLE_STATUSES = new Set(['open', 'waiting'])

type QuiboLaunchTicketButtonProps = {
  ticket: QuiboEngineTicket
  actorRole: string | null
  busyActionId: string | null
  onLaunch: (ticketId: string) => void
  tabIndex?: number
}

export function QuiboLaunchTicketButton({
  ticket,
  actorRole,
  busyActionId,
  onLaunch,
  tabIndex
}: QuiboLaunchTicketButtonProps): React.JSX.Element {
  const t = useTranslate()
  const launching = busyActionId === ticket.id
  let blockedReason: string | null = null
  if (actorRole === 'viewer') {
    blockedReason = t(
      'quibo.shell.tasks.launchViewer',
      'Viewers cannot launch tickets in this organisation.'
    )
  } else if (!launching && !LAUNCHABLE_STATUSES.has(ticket.status)) {
    blockedReason = t(
      'quibo.shell.tasks.launchNotReady',
      'Only tickets that have not started can be launched.'
    )
  }
  const disabled = blockedReason !== null || busyActionId !== null

  // The tooltip wrapper stays mounted so the button keeps focus when a launch disables it.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why aria-disabled, not disabled: it keeps focus and hover, so the tooltip can say why. */}
        <Button
          size="xs"
          className="h-7 w-28 aria-disabled:cursor-default"
          aria-disabled={disabled || undefined}
          tabIndex={tabIndex}
          onClick={() => {
            if (!disabled) {
              onLaunch(ticket.id)
            }
          }}
        >
          {launching ? (
            <LoaderCircle className="size-3 animate-spin" />
          ) : (
            <Play className="size-3" />
          )}
          {launching
            ? t('quibo.shell.needsYou.launching', 'Launching…')
            : t('quibo.shell.tasks.launch', 'Launch')}
        </Button>
      </TooltipTrigger>
      {blockedReason ? (
        <TooltipContent side="top" sideOffset={4}>
          {blockedReason}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}
