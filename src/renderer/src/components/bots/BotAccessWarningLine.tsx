import React, { useId } from 'react'
import { ChevronDown, TriangleAlert } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_ACCESS_COPY } from '../../../../shared/bots/bot-access-copy'
import { botAccessSummary, type BotAccessConnector } from '../../../../shared/bots/bot-access-reach'
import { BotAccessReachList } from './BotAccessReach'
import { useBotAccessPlace } from './use-bot-access-place'

/** Once someone else can ask: one warning line that opens what they reach (permission, Google…) below
 *  it, so it is seen before setup turns on. Screen readers also hear the full control sentence. */
export function BotAccessWarningLine({
  bot,
  others,
  connector
}: {
  bot: Bot
  others: readonly string[]
  connector: BotAccessConnector
}): React.JSX.Element {
  const t = useTranslate()
  const place = useBotAccessPlace(bot.hostId)
  const { control } = botAccessSummary(others)
  const full = t(`bots.access.${control.id}`, BOT_ACCESS_COPY[control.id], {
    ...control.values,
    name: bot.name,
    ...place
  })
  const describedBy = useId()
  return (
    <Collapsible className="mt-2">
      {/* Named by its visible words, so voice control can say them; the full sentence describes it. */}
      <CollapsibleTrigger
        aria-describedby={describedBy}
        className="group flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left text-xs text-status-warning-text outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">
          {t('bots.access.actsAsYou', BOT_ACCESS_COPY.actsAsYou, place)}
        </span>
        <ChevronDown
          className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-180"
          aria-hidden
        />
      </CollapsibleTrigger>
      <span id={describedBy} className="sr-only">
        {full}
      </span>
      {/* Mounted only while open, so the reach signals aren't read at rest. */}
      <CollapsibleContent>
        <BotAccessReachList bot={bot} connector={connector} className="space-y-2 pt-2 text-sm" />
      </CollapsibleContent>
    </Collapsible>
  )
}
