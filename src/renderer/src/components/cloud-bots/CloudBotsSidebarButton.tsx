// The Bots section's way to the team's cloud bots, with a dot while any of them needs you.
import React from 'react'
import { Cloud } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { openCloudBotPage } from './cloud-bot-page-open'
import { useCloudBotsAccess } from './use-cloud-bots-access'
import { useCloudBotsQuery } from './use-cloud-bots-query'

const NEEDS_YOU_POLL_MS = 60_000

function NeedsYouDot(): React.JSX.Element | null {
  const needsYou = useCloudBotsQuery('needsYou', {}, NEEDS_YOU_POLL_MS)
  return needsYou.state === 'ready' && needsYou.value.items.length > 0 ? (
    <span
      aria-hidden
      className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-status-warning"
    />
  ) : null
}

export function CloudBotsSidebarButton(): React.JSX.Element | null {
  const t = useTranslate()
  const access = useCloudBotsAccess()
  if (access === 'off') {
    return null
  }
  const label = t('cloudBots.sidebar.open', 'Orca Cloud bots')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="relative shrink-0"
          aria-label={label}
          onClick={() => openCloudBotPage({ botId: null, view: 'runs' })}
        >
          <Cloud className="size-3" />
          <NeedsYouDot />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
