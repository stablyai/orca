// A schedule's recent runs, newest first: when each slot (or start by hand) was, and what came of
// it, with the server's reason for every skip. Read only while the row is open.
import React from 'react'
import { CircleCheck, CircleSlash, Hand } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ScheduleFireView } from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { formatScheduleTime } from './cloud-bot-schedule-draft'
import { scheduleFireOutcomeCopy, scheduleFireSkipped } from './cloud-bot-schedule-copy'
import { useCloudBotsQuery } from './use-cloud-bots-query'

const FIRES_SHOWN = 10

export function CloudBotScheduleFiresList({
  fires
}: {
  fires: readonly ScheduleFireView[]
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  if (fires.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t('cloudBots.schedules.noFires', 'It hasn’t run yet.')}
      </p>
    )
  }
  return (
    <ul className="space-y-1">
      {fires.map((fire) => {
        const skipped = scheduleFireSkipped(fire)
        const Icon = fire.kind === 'manual' ? Hand : skipped ? CircleSlash : CircleCheck
        return (
          <li key={fire.fireKey} className="flex items-start gap-2 text-xs">
            <Icon
              aria-hidden
              className={cn(
                'mt-px size-3.5 shrink-0',
                skipped ? 'text-[var(--status-warning)]' : 'text-muted-foreground'
              )}
            />
            <span className="w-36 shrink-0 tabular-nums text-muted-foreground">
              {formatScheduleTime(fire.slotAt ?? fire.at, locale)}
            </span>
            <span className={cn('min-w-0 flex-1 break-words', skipped ? null : 'text-foreground')}>
              {fire.kind === 'manual'
                ? t('cloudBots.schedules.fire.byHand', 'By hand: {{outcome}}', {
                    outcome: scheduleFireOutcomeCopy(fire, t)
                  })
                : scheduleFireOutcomeCopy(fire, t)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function CloudBotScheduleFires({
  botId,
  scheduleId
}: {
  botId: string
  scheduleId: string
}): React.JSX.Element {
  const t = useTranslate()
  const fires = useCloudBotsQuery('listScheduleFires', { botId, scheduleId, limit: FIRES_SHOWN })
  if (fires.state === 'loading') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('cloudBots.schedules.loadingFires', 'Loading runs…')}
      </p>
    )
  }
  if (fires.state === 'error') {
    return <p className="text-xs text-destructive">{cloudBotsFailureCopy(fires.failure, t)}</p>
  }
  return <CloudBotScheduleFiresList fires={fires.value.fires} />
}
