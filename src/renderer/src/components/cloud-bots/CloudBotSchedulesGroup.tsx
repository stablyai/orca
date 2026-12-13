// A cloud bot's schedules in its Settings: each rule in words with its next run on this computer's
// clock, on/off (pause and resume), Run now, edit, and the recent runs with why any was skipped.
// Shown once the connector says it serves schedules; editing needs `configure`, Run now `ask`.
import React, { useState } from 'react'
import { CalendarClock, ChevronRight, Pencil, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { GetBotResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'
import type { ScheduleView } from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { formatScheduleTime, localTimeZone } from './cloud-bot-schedule-draft'
import { scheduleRuleText } from './cloud-bot-schedule-rule'
import { timeZoneLabel, timeZoneOption } from './cloud-bot-time-zones'
import { CloudBotScheduleEditor } from './CloudBotScheduleEditor'
import { CloudBotScheduleFires } from './CloudBotScheduleFires'
import { useCloudBotsFeatures } from './use-cloud-bots-features'
import { useCloudBotSchedules, type CloudBotScheduleActions } from './use-cloud-bot-schedules'
import type { CloudBotsQuery } from './use-cloud-bots-query'

export const SCHEDULES_FEATURE = 'schedules'
/** The year whose January and July give a zone's short names (EST/EDT); read once, not per render. */
const LABEL_YEAR = new Date().getFullYear()

function useRuleLine(schedule: ScheduleView): string {
  const t = useTranslate()
  const locale = useIntlLocale()
  const rule = scheduleRuleText(schedule.cron, t, locale)
  // The rule reads on the schedule's clock, the next run on yours: say whose clock each is
  // whenever they differ, so "9:00 AM" and "6:00 AM" side by side never look like a mistake.
  const elsewhere = schedule.timezone !== localTimeZone()
  const zone = timeZoneLabel(timeZoneOption(schedule.timezone, locale, LABEL_YEAR))
  const ruleLine = elsewhere
    ? t('cloudBots.schedules.ruleIn', '{{rule}}, {{zone}} time', { rule, zone })
    : rule
  if (schedule.state === 'stopped') {
    return t('cloudBots.schedules.stoppedLine', '{{rule}} · Stopped: it won’t run again', {
      rule: ruleLine
    })
  }
  const when =
    schedule.state === 'paused'
      ? t('cloudBots.schedules.paused', 'Paused')
      : schedule.nextRunAt
        ? elsewhere
          ? t('cloudBots.schedules.nextYours', 'Next {{when}} your time', {
              when: formatScheduleTime(schedule.nextRunAt, locale)
            })
          : t('cloudBots.schedules.next', 'Next {{when}}', {
              when: formatScheduleTime(schedule.nextRunAt, locale)
            })
        : t('cloudBots.schedules.noNext', 'No more runs')
  return `${ruleLine} · ${when}`
}

function ScheduleRow({
  schedule,
  botId,
  configure,
  canAsk,
  actions,
  onEdit,
  onSetUpAgain
}: {
  schedule: ScheduleView
  botId: string
  configure: boolean
  canAsk: boolean
  actions: CloudBotScheduleActions
  onEdit: () => void
  /** A stopped schedule can't resume: this starts a new one from its settings. */
  onSetUpAgain: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const busy = actions.pending.has(`schedule:${schedule.scheduleId}`)
  const live = schedule.state !== 'stopped'
  const detail = useRuleLine(schedule)
  return (
    <>
      <SettingsInsetRow
        icon={<CalendarClock />}
        title={
          <span className="inline-flex items-center gap-1">
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3 text-muted-foreground transition-transform',
                open && 'rotate-90'
              )}
            />
            {schedule.name}
          </span>
        }
        detail={detail}
        wrapDetail
        muted={!live}
        onOpen={() => setOpen((value) => !value)}
        wrapEnd="button"
        end={
          live ? (
            <>
              {canAsk ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actions.pending.has(`run:${schedule.scheduleId}`)}
                  onClick={() => actions.runNow(schedule)}
                >
                  {t('cloudBots.schedules.runNow', 'Run now')}
                </Button>
              ) : null}
              {configure ? (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('cloudBots.schedules.edit', 'Edit schedule')}
                    onClick={onEdit}
                  >
                    <Pencil />
                  </Button>
                  <Switch
                    size="compact"
                    checked={schedule.state === 'active'}
                    aria-label={t('cloudBots.schedules.on', 'On')}
                    {...(busy ? { pending: 'saving' as const, disabled: true } : {})}
                    onCheckedChange={(on) => actions.setState(schedule, on ? 'active' : 'paused')}
                  />
                </>
              ) : null}
            </>
          ) : configure ? (
            <Button type="button" variant="outline" size="xs" onClick={onSetUpAgain}>
              {t('cloudBots.schedules.setUpAgain', 'Set up again')}
            </Button>
          ) : // null, not undefined: a stopped row keeps its text toggle without a second chevron.
          null
        }
      />
      {open ? (
        <div data-inset-row="" className="space-y-2 py-2 pr-3 pl-9">
          <CloudBotScheduleFires botId={botId} scheduleId={schedule.scheduleId} />
          {configure && live ? (
            <div className="flex gap-1.5">
              {confirmStop ? (
                <>
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    disabled={busy}
                    onClick={() => actions.stop(schedule)}
                  >
                    {t('cloudBots.schedules.stopConfirm', 'Stop for good')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setConfirmStop(false)}
                  >
                    {t('cloudBots.schedules.keep', 'Keep it')}
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setConfirmStop(true)}
                >
                  {t('cloudBots.schedules.stop', 'Stop schedule…')}
                </Button>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

export function CloudBotSchedulesView({
  botId,
  configure,
  canAsk,
  list,
  actions
}: {
  botId: string
  configure: boolean
  canAsk: boolean
  list: CloudBotsQuery<{ schedules: ScheduleView[] }>
  actions: CloudBotScheduleActions
}): React.JSX.Element {
  const t = useTranslate()
  // A new schedule (blank, or seeded from a stopped one), or an existing one being edited.
  const [editing, setEditing] = useState<
    { kind: 'new'; seed: ScheduleView | null } | { kind: 'edit'; schedule: ScheduleView } | null
  >(null)
  const schedules = list.state === 'ready' ? list.value.schedules : []
  const policy = schedules[0]?.policy
  const saving =
    editing?.kind === 'new'
      ? actions.pending.has('schedule:new')
      : editing?.kind === 'edit'
        ? actions.pending.has(`schedule:${editing.schedule.scheduleId}`)
        : false
  const target = editing?.kind === 'edit' ? editing.schedule : null
  return (
    <SettingsInsetGroup
      title={t('cloudBots.schedules.title', 'Schedules')}
      action={
        configure ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setEditing({ kind: 'new', seed: null })}
          >
            <Plus />
            {t('cloudBots.schedules.add', 'New schedule')}
          </Button>
        ) : null
      }
      foot={t(
        'cloudBots.schedules.foot',
        'Times follow each schedule’s time zone through daylight saving. Runs are at least {{minutes}} minutes apart, and a time is skipped while the last run is still open. Turning one off pauses it until you turn it back on; stopping ends it for good.',
        { minutes: policy?.minIntervalMinutes ?? 15 }
      )}
    >
      {list.state === 'error' ? (
        <SettingsInsetRow
          title={t('cloudBots.schedules.loadFailed', 'Couldn’t load schedules.')}
          detail={cloudBotsFailureCopy(list.failure, t)}
          end={
            <Button type="button" variant="outline" size="xs" onClick={list.reload}>
              {t('cloudBots.retry', 'Retry')}
            </Button>
          }
        />
      ) : list.state === 'loading' ? (
        <SettingsInsetRow muted title={t('cloudBots.schedules.loading', 'Loading…')} />
      ) : schedules.length === 0 ? (
        <SettingsInsetRow
          muted
          title={t('cloudBots.schedules.none', 'No schedules')}
          detail={t(
            'cloudBots.schedules.noneDetail',
            'Run this bot on a repeating time, such as every weekday morning.'
          )}
        />
      ) : (
        schedules.map((schedule) => (
          <ScheduleRow
            key={schedule.scheduleId}
            schedule={schedule}
            botId={botId}
            configure={configure}
            canAsk={canAsk}
            actions={actions}
            onEdit={() => setEditing({ kind: 'edit', schedule })}
            onSetUpAgain={() => setEditing({ kind: 'new', seed: schedule })}
          />
        ))
      )}
      {editing ? (
        <CloudBotScheduleEditor
          key={target?.scheduleId ?? 'new'}
          open
          onOpenChange={(next) => (next ? undefined : setEditing(null))}
          schedule={target}
          seed={editing.kind === 'new' ? editing.seed : null}
          saving={saving}
          onSave={(draft) => actions.save(draft, target)}
        />
      ) : null}
    </SettingsInsetGroup>
  )
}

export function CloudBotSchedulesGroup({ bot }: { bot: GetBotResponse }): React.JSX.Element | null {
  const features = useCloudBotsFeatures()
  const served = features?.has(SCHEDULES_FEATURE) === true
  const botId = bot.bot.botId
  const { list, actions } = useCloudBotSchedules(served ? botId : null)
  // A connector from before schedules would 404 every call: show nothing until it says it serves them.
  if (!served) {
    return null
  }
  const capabilities = bot.me.capabilities
  return (
    <CloudBotSchedulesView
      botId={botId}
      configure={capabilities.includes('configure')}
      canAsk={capabilities.includes('ask')}
      list={list}
      actions={actions}
    />
  )
}
