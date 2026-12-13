// A cloud bot's schedules, live: the list re-read while Settings shows it, and each action as one
// C1 call that keeps its requestId across a retry and re-reads the list when it lands. Edits and
// pause/resume are bound to the etag this page read, so a schedule changed meanwhile is refused.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  PreviewScheduleResponse,
  ScheduleView
} from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'
import type * as z from 'zod'
import {
  cronOfDraft,
  scheduleDraftChanges,
  type CloudBotScheduleDraft
} from './cloud-bot-schedule-draft'
import { scheduleFireOutcomeCopy } from './cloud-bot-schedule-copy'
import { useCloudBotActionRunner } from './use-cloud-bot-run-actions'
import { useCloudBotsQuery, type CloudBotsQuery } from './use-cloud-bots-query'

const LIST_POLL_MS = 60_000
const PREVIEW_DEBOUNCE_MS = 400
const PREVIEW_COUNT = 5

export type CloudBotScheduleActions = {
  pending: ReadonlySet<string>
  /** Creates (no schedule) or edits; resolves true once saved. */
  save: (draft: CloudBotScheduleDraft, schedule: ScheduleView | null) => Promise<boolean>
  setState: (schedule: ScheduleView, state: 'active' | 'paused') => void
  runNow: (schedule: ScheduleView) => void
  stop: (schedule: ScheduleView) => void
}

export function useCloudBotSchedules(botId: string | null): {
  list: CloudBotsQuery<{ schedules: ScheduleView[] }>
  actions: CloudBotScheduleActions
} {
  const t = useTranslate()
  const list = useCloudBotsQuery('listSchedules', botId ? { botId } : null, LIST_POLL_MS, {
    pauseWhileHidden: true
  })
  const runner = useCloudBotActionRunner(list.reload)
  const v = 1 as const
  const id = botId ?? ''
  const actions: CloudBotScheduleActions = {
    pending: runner.pending,
    save: async (draft, schedule) => {
      if (!schedule) {
        const result = await runner.run('schedule:new', 'createSchedule', (requestId) => ({
          botId: id,
          body: {
            v,
            requestId,
            name: draft.name.trim(),
            prompt: draft.prompt.trim(),
            cron: cronOfDraft(draft),
            timezone: draft.timezone,
            conversationMode: draft.conversationMode
          }
        }))
        return result.ok
      }
      const result = await runner.run(
        `schedule:${schedule.scheduleId}`,
        'patchSchedule',
        (requestId) => ({
          botId: id,
          scheduleId: schedule.scheduleId,
          body: {
            v,
            requestId,
            expectedEtag: schedule.etag,
            ...scheduleDraftChanges(schedule, draft)
          }
        })
      )
      return result.ok
    },
    setState: (schedule, state) =>
      void runner.run(`schedule:${schedule.scheduleId}`, 'patchSchedule', (requestId) => ({
        botId: id,
        scheduleId: schedule.scheduleId,
        body: { v, requestId, expectedEtag: schedule.etag, state }
      })),
    runNow: (schedule) =>
      void runner
        .run(`run:${schedule.scheduleId}`, 'runSchedule', (requestId) => ({
          botId: id,
          scheduleId: schedule.scheduleId,
          body: { v, requestId }
        }))
        .then((result) => {
          if (!result.ok) {
            return
          }
          // A start by hand can still be skipped (a run is open, no capacity): say which.
          const { fire } = result.value
          const copy = scheduleFireOutcomeCopy(fire, t)
          if (fire.outcome === 'accepted') {
            toast.success(copy)
          } else {
            toast.info(copy)
          }
        }),
    stop: (schedule) =>
      void runner.run(`schedule:${schedule.scheduleId}`, 'stopSchedule', (requestId) => ({
        botId: id,
        scheduleId: schedule.scheduleId,
        body: { v, requestId }
      }))
  }
  return { list, actions }
}

/** The server's next runs for the rule being edited, re-asked a moment after typing stops. */
export function useCloudBotSchedulePreview(
  cron: string,
  timezone: string
): CloudBotsQuery<z.infer<typeof PreviewScheduleResponse>> | null {
  // The rule the editor opened with is asked at once; later edits wait for typing to pause.
  const [settled, setSettled] = useState({ cron, timezone })
  useEffect(() => {
    const timer = setTimeout(() => setSettled({ cron, timezone }), PREVIEW_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [cron, timezone])
  // The wire's own minimum: a shorter rule is never a five-field cron, so don't ask.
  const askable = settled.cron.length >= 9 && settled.timezone.length > 0
  const preview = useCloudBotsQuery(
    'previewSchedule',
    askable
      ? { body: { v: 1, cron: settled.cron, timezone: settled.timezone, count: PREVIEW_COUNT } }
      : null
  )
  return askable ? preview : null
}
