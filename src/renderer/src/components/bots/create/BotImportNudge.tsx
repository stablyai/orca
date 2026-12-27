// New bot's line for a first bot when another app's bots are on this computer: "We found 2 bots in OpenClaw."
import React, { useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { ownBotHost } from '@/lib/bot-hosts'
import { botImportNudge } from '../../../../../shared/bots/create/bot-import'
import { useBotImportSources } from './bot-import-sources'

const DISMISSED_KEY = 'orca.bots.import-nudge-dismissed'

export function BotImportNudge({
  open,
  onImport
}: {
  open: boolean
  onImport: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const firstBot = useBots().length === 0
  const read = useBotImportSources(open && firstBot && !dismissed, ownBotHost().hostId)
  const nudge = firstBot && read.status === 'ready' ? botImportNudge(read.sources) : null
  if (!nudge || dismissed) {
    return null
  }
  const dismissLabel = t('bots.import.nudgeDismiss', "Don't show again")
  return (
    <div className="@container rounded-lg border border-border px-2.5 py-2 text-[13px]">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 @min-[20rem]:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
        <AgentIcon agent={nudge.app} size={16} className="shrink-0" />
        <span className="min-w-0 text-pretty wrap-anywhere">
          {nudge.count === 1
            ? t('bots.import.nudgeOne', 'We found a bot in {{app}}.', { app: nudge.label })
            : t('bots.import.nudgeMany', 'We found {{count}} bots in {{app}}.', {
                count: nudge.count,
                app: nudge.label
              })}
        </span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="col-start-2 row-start-2 h-auto min-h-6 max-w-full justify-self-start whitespace-normal @min-[20rem]:col-start-3 @min-[20rem]:row-start-1"
          onClick={onImport}
        >
          {nudge.count === 1
            ? t('bots.import.nudgeActionOne', 'Bring it over')
            : t('bots.import.nudgeActionMany', 'Bring one over')}
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="col-start-3 row-start-1 @min-[20rem]:col-start-4"
              aria-label={dismissLabel}
              onClick={() => {
                setDismissed(true)
                try {
                  localStorage.setItem(DISMISSED_KEY, '1')
                } catch {
                  // Keep the prompt dismissed for this dialog even when storage is unavailable.
                }
              }}
            >
              <X className="text-muted-foreground" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{dismissLabel}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
