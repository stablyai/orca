// Create or edit a cloud bot's schedule: what it asks the bot, when (the automations' presets or a
// custom cron, on a named time zone), and whether each run starts a new conversation. The server's
// preview lists the next runs as the rule is typed, on this computer's clock and the schedule's.
import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ScheduleView } from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'
import { Field } from '../automations/automation-page-parts'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { CloudBotScheduleWhenFields } from './CloudBotScheduleWhenFields'
import {
  cronOfDraft,
  draftOfSchedule,
  emptyScheduleDraft,
  formatScheduleTime,
  localTimeZone,
  scheduleDraftComplete,
  zoneAbbreviation,
  type CloudBotScheduleDraft
} from './cloud-bot-schedule-draft'
import { schedulePreviewReasonCopy } from './cloud-bot-schedule-copy'
import { useCloudBotSchedulePreview } from './use-cloud-bot-schedules'

function NextRuns({ draft }: { draft: CloudBotScheduleDraft }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const preview = useCloudBotSchedulePreview(cronOfDraft(draft), draft.timezone)
  const here = localTimeZone()
  if (!preview || preview.state === 'loading') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('cloudBots.schedules.previewing', 'Checking the rule…')}
      </p>
    )
  }
  if (preview.state === 'error') {
    return <p className="text-xs text-destructive">{cloudBotsFailureCopy(preview.failure, t)}</p>
  }
  const { value } = preview
  if (!value.ok) {
    return (
      <p className="text-xs text-destructive">
        {schedulePreviewReasonCopy(value.reason, value.policy.minIntervalMinutes, t)}
      </p>
    )
  }
  if (value.nextRuns.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t('cloudBots.schedules.never', 'This rule never runs again.')}
      </p>
    )
  }
  return (
    <ul className="space-y-0.5 text-xs tabular-nums">
      {value.nextRuns.map((at) => (
        <li key={at} className="flex flex-wrap gap-x-2">
          {/* Your clock first, with its DST-aware abbreviation; the schedule's own clock beside it. */}
          <span>
            {formatScheduleTime(at, locale)} {zoneAbbreviation(at, locale, here)}
          </span>
          {draft.timezone !== here ? (
            <span className="text-muted-foreground">
              {formatScheduleTime(at, locale, draft.timezone)}{' '}
              {zoneAbbreviation(at, locale, draft.timezone)}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

export function CloudBotScheduleEditor({
  open,
  onOpenChange,
  schedule,
  seed,
  saving,
  onSave
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The schedule being edited; null for a new one. */
  schedule: ScheduleView | null
  /** A new schedule's starting values, from a stopped one being set up again. */
  seed?: ScheduleView | null
  saving: boolean
  /** Resolves true once saved; the dialog then closes. */
  onSave: (draft: CloudBotScheduleDraft) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<CloudBotScheduleDraft>(() =>
    schedule ? draftOfSchedule(schedule) : seed ? draftOfSchedule(seed) : emptyScheduleDraft()
  )
  const patch = (next: Partial<CloudBotScheduleDraft>): void =>
    setDraft((current) => ({ ...current, ...next }))
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent scrollable className="max-h-[calc(100dvh-2rem)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {schedule
              ? t('cloudBots.schedules.editTitle', 'Edit schedule')
              : t('cloudBots.schedules.newTitle', 'New schedule')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'cloudBots.schedules.editorDetail',
              'The bot gets this request on each run, even with every Orca app closed.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field label={t('cloudBots.schedules.name', 'Name')}>
            <Input
              value={draft.name}
              maxLength={80}
              placeholder={t('cloudBots.schedules.namePlaceholder', 'Weekly dependency check')}
              onChange={(event) => patch({ name: event.target.value })}
            />
          </Field>
          <Field label={t('cloudBots.schedules.prompt', 'Request')}>
            <Textarea
              rows={3}
              value={draft.prompt}
              maxLength={8_000}
              placeholder={t(
                'cloudBots.schedules.promptPlaceholder',
                'What the bot should do each time'
              )}
              onChange={(event) => patch({ prompt: event.target.value })}
            />
          </Field>
          <CloudBotScheduleWhenFields draft={draft} onChange={patch} />
          <Field label={t('cloudBots.schedules.nextRuns', 'Next runs on your clock')}>
            <NextRuns draft={draft} />
          </Field>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t('cloudBots.settings.discard', 'Discard')}
          </Button>
          <Button
            type="button"
            disabled={saving || !scheduleDraftComplete(draft)}
            onClick={() =>
              void onSave(draft).then((saved) => (saved ? onOpenChange(false) : undefined))
            }
          >
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {schedule
              ? t('cloudBots.settings.save', 'Save')
              : t('cloudBots.schedules.create', 'Create schedule')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
