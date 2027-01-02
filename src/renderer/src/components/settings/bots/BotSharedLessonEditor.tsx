import { useState } from 'react'
import type { Bot } from '#shared/bot-types'
import {
  BOT_SHARED_LESSON_LIMITS,
  type BotSharedLesson
} from '#shared/bots/lessons/bot-shared-lesson'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import {
  canSaveLessonDraft,
  createLessonDraft,
  toggleLessonTargetBot,
  type BotSharedLessonDraft
} from './bot-shared-lessons-state'

export function BotSharedLessonEditor({
  lesson,
  bots,
  mode,
  busy,
  onPrimary,
  onSecondary
}: {
  lesson: BotSharedLesson
  bots: readonly Bot[]
  mode: 'approve' | 'edit'
  busy: boolean
  onPrimary: (draft: BotSharedLessonDraft) => Promise<void> | void
  onSecondary: () => Promise<void> | void
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<BotSharedLessonDraft>(() =>
    createLessonDraft(lesson, new Set(bots.map((bot) => bot.id)))
  )
  const valid = canSaveLessonDraft(draft, true)
  const idPrefix = `shared-lesson-${lesson.id}`

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label variant="settings" htmlFor={`${idPrefix}-title`}>
          {t('settings.bots.sharedLessons.fieldTitle', 'Lesson title')}
        </Label>
        <Input
          id={`${idPrefix}-title`}
          value={draft.title}
          maxLength={BOT_SHARED_LESSON_LIMITS.title}
          disabled={busy}
          onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
        />
      </div>
      <div className="space-y-1.5">
        <Label variant="settings" htmlFor={`${idPrefix}-when`}>
          {t('settings.bots.sharedLessons.fieldWhenToUse', 'When bots should read this')}
        </Label>
        <Input
          id={`${idPrefix}-when`}
          value={draft.whenToUse}
          maxLength={BOT_SHARED_LESSON_LIMITS.whenToUse}
          disabled={busy}
          onChange={(event) => setDraft((prev) => ({ ...prev, whenToUse: event.target.value }))}
        />
      </div>
      <div className="space-y-1.5">
        <Label variant="settings" htmlFor={`${idPrefix}-body`}>
          {t('settings.bots.sharedLessons.fieldBody', 'Generalized lesson')}
        </Label>
        <Textarea
          id={`${idPrefix}-body`}
          rows={4}
          value={draft.body}
          maxLength={BOT_SHARED_LESSON_LIMITS.body}
          disabled={busy}
          onChange={(event) => setDraft((prev) => ({ ...prev, body: event.target.value }))}
        />
      </div>
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">
          {t('settings.bots.sharedLessons.fieldTargetBots', 'Bots that can use this lesson')}
        </p>
        {bots.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.bots.sharedLessons.noBotsAvailable',
              'Create a bot before approving a shared lesson.'
            )}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {bots.map((bot) => {
              const checked = draft.targetBotIds.includes(bot.id)
              const checkId = `${idPrefix}-bot-${bot.id}`
              return (
                <label
                  key={bot.id}
                  htmlFor={checkId}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground hover:bg-accent/50"
                >
                  <Checkbox
                    id={checkId}
                    checked={checked}
                    disabled={busy}
                    onCheckedChange={() => setDraft((prev) => toggleLessonTargetBot(prev, bot.id))}
                  />
                  <BotAvatar bot={bot} className="size-4 rounded text-3xs" />
                  <span>{bot.name}</span>
                </label>
              )
            })}
          </div>
        )}
        {draft.targetBotIds.length === 0 && bots.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.bots.sharedLessons.selectAtLeastOneBot',
              'Choose at least one bot to share this lesson with.'
            )}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2 pt-1">
        <Button size="sm" disabled={busy || !valid} onClick={() => void onPrimary(draft)}>
          {mode === 'approve'
            ? t('settings.bots.sharedLessons.approve', 'Approve')
            : t('settings.bots.sharedLessons.saveChanges', 'Save changes')}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void onSecondary()}>
          {mode === 'approve'
            ? t('settings.bots.sharedLessons.decline', 'Decline')
            : t('settings.bots.sharedLessons.cancel', 'Cancel')}
        </Button>
      </div>
    </div>
  )
}
