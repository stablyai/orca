import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { Bot } from '#shared/bot-types'
import { BOTS_LESSONS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotSharedLesson } from '#shared/bots/lessons/bot-shared-lesson'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import {
  SETTINGS_GROUP_BLOCK_CLASS,
  SettingsGroup,
  SettingsGroupHeader
} from '../section-layout/SettingsGroup'
import { BotSharedLessonEditor } from './BotSharedLessonEditor'
import {
  clearEditingLessonId,
  partitionSharedLessons,
  type BotCatalogLoadStatus
} from './bot-shared-lessons-state'
import { useBotSharedLessons, useLocalBotCatalogStatus } from './use-bot-shared-lessons'

function formatLessonDate(iso: string): string {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) {
    return iso
  }
  return new Date(parsed).toLocaleString(getIntlLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short'
  })
}

function LessonProvenanceLine({
  lesson,
  botNames
}: {
  lesson: BotSharedLesson
  botNames: ReadonlyMap<string, string>
}): React.JSX.Element {
  const t = useTranslate()
  const { provenance } = lesson
  const sourceName =
    botNames.get(provenance.sourceBotId) ?? provenance.sourceBotName ?? provenance.sourceBotId
  const learnedAt = formatLessonDate(provenance.learnedAt)
  return (
    <p className="text-xs text-muted-foreground wrap-anywhere">
      {t('settings.bots.sharedLessons.provenance', 'Learned by {{bot}} · {{when}}', {
        bot: sourceName,
        when: learnedAt
      })}
      {provenance.sourceTask
        ? ` · ${t('settings.bots.sharedLessons.provenanceTask', 'Task: {{task}}', {
            task: provenance.sourceTask
          })}`
        : null}
      {provenance.sourceItemId !== undefined
        ? ` · ${t('settings.bots.sharedLessons.provenanceItem', 'Item #{{item}}', {
            item: String(provenance.sourceItemId)
          })}`
        : null}
    </p>
  )
}

function ApprovedLessonRow({
  lesson,
  bots,
  botsStatus,
  onRetryBots,
  botNames,
  busy,
  editing,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onWithdraw
}: {
  lesson: BotSharedLesson
  bots: readonly Bot[]
  botsStatus: BotCatalogLoadStatus
  onRetryBots: () => void
  botNames: ReadonlyMap<string, string>
  busy: boolean
  editing: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onSaveEdit: Parameters<typeof BotSharedLessonEditor>[0]['onPrimary']
  onWithdraw: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <li className="space-y-3 rounded-lg border border-border bg-background/60 p-3.5">
      {editing ? (
        <BotSharedLessonEditor
          key={lesson.id}
          lesson={lesson}
          bots={bots}
          botsStatus={botsStatus}
          onRetryBots={onRetryBots}
          mode="edit"
          busy={busy}
          onPrimary={onSaveEdit}
          onSecondary={onCancelEdit}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium text-foreground wrap-anywhere">{lesson.title}</p>
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {t('settings.bots.sharedLessons.whenLabel', 'When: {{when}}', {
                  when: lesson.whenToUse
                })}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button size="sm" variant="outline" disabled={busy} onClick={onStartEdit}>
                {t('settings.bots.sharedLessons.edit', 'Edit')}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={onWithdraw}>
                {t('settings.bots.sharedLessons.withdraw', 'Withdraw')}
              </Button>
            </div>
          </div>
          <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground/90 wrap-anywhere">
            {lesson.body}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {lesson.targetBotIds.map((botId) => (
              <Badge key={botId} variant="secondary">
                {botNames.get(botId) ?? t('settings.bots.sharedLessons.removedBot', 'Removed bot')}
              </Badge>
            ))}
          </div>
          <LessonProvenanceLine lesson={lesson} botNames={botNames} />
        </>
      )}
    </li>
  )
}

export function BotSharedLessonsSection(): React.JSX.Element | null {
  const t = useTranslate()
  const supported = useBotHostHas(LOCAL_EXECUTION_HOST_ID, BOTS_LESSONS_RUNTIME_CAPABILITY)
  const bots = useHostBots(LOCAL_EXECUTION_HOST_ID)
  const botCatalog = useLocalBotCatalogStatus()
  const state = useBotSharedLessons(supported)
  const [editingId, setEditingId] = useState<string | null>(null)

  const botNames = useMemo(() => new Map(bots.map((bot) => [bot.id, bot.name])), [bots])
  const { pending, approved } = useMemo(
    () => partitionSharedLessons(state.lessons),
    [state.lessons]
  )

  if (!supported) {
    return null
  }

  return (
    <div className="space-y-3">
      <SettingsGroupHeader
        title={t('settings.bots.sharedLessons.title', 'Shared lessons')}
        action={
          pending.length > 0 ? (
            <Badge variant="warning">
              {t('settings.bots.sharedLessons.pendingBadge', '{{count}} pending', {
                count: pending.length
              })}
            </Badge>
          ) : undefined
        }
      />
      <SettingsGroup>
        <section className={SETTINGS_GROUP_BLOCK_CLASS}>
          <SettingsSubsectionHeader
            title={t('settings.bots.sharedLessons.reviewHeading', 'Cross-bot lessons')}
            description={t(
              'settings.bots.sharedLessons.description',
              'Review generalized lessons bots propose before sharing them. Approved lessons stay in one place and bots read them only on demand for matching work.'
            )}
          />
          {state.error ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              <span className="wrap-anywhere">{state.error}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={state.refreshing}
                onClick={state.reload}
              >
                {state.refreshing
                  ? t('settings.bots.sharedLessons.refreshing', 'Refreshing…')
                  : t('settings.bots.sharedLessons.retry', 'Retry')}
              </Button>
            </div>
          ) : null}
          {state.loading ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t('settings.bots.sharedLessons.loading', 'Loading shared lessons…')}
            </p>
          ) : pending.length === 0 && approved.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.bots.sharedLessons.empty',
                'No shared lessons yet. When a bot proposes a reusable lesson, it appears here for your review.'
              )}
            </p>
          ) : (
            <div className="space-y-6">
              {pending.length > 0 ? (
                <div className="space-y-2.5">
                  <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {t('settings.bots.sharedLessons.pendingHeading', 'Pending approval')}
                  </h4>
                  <ul className="space-y-3">
                    {pending.map((lesson) => (
                      <li
                        key={lesson.id}
                        className="space-y-3 rounded-lg border border-border bg-background/60 p-3.5"
                      >
                        <LessonProvenanceLine lesson={lesson} botNames={botNames} />
                        <BotSharedLessonEditor
                          key={lesson.id}
                          lesson={lesson}
                          bots={bots}
                          botsStatus={botCatalog.status}
                          onRetryBots={botCatalog.retry}
                          mode="approve"
                          busy={state.busyIds.has(lesson.id)}
                          onPrimary={async (draft) => {
                            const ok = await state.approve(lesson.id, draft)
                            if (ok) {
                              toast.success(
                                t(
                                  'settings.bots.sharedLessons.approvedToast',
                                  'Shared lesson approved.'
                                )
                              )
                            }
                          }}
                          onSecondary={async () => {
                            const ok = await state.decline(lesson.id)
                            if (ok) {
                              toast.info(
                                t(
                                  'settings.bots.sharedLessons.declinedToast',
                                  'Shared lesson proposal declined.'
                                )
                              )
                            }
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {approved.length > 0 ? (
                <div className="space-y-2.5">
                  <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {t('settings.bots.sharedLessons.approvedHeading', 'Approved lessons')}
                  </h4>
                  <ul className="space-y-3">
                    {approved.map((lesson) => (
                      <ApprovedLessonRow
                        key={lesson.id}
                        lesson={lesson}
                        bots={bots}
                        botsStatus={botCatalog.status}
                        onRetryBots={botCatalog.retry}
                        botNames={botNames}
                        busy={state.busyIds.has(lesson.id)}
                        editing={editingId === lesson.id}
                        onStartEdit={() => setEditingId(lesson.id)}
                        onCancelEdit={() =>
                          setEditingId((current) => clearEditingLessonId(current, lesson.id))
                        }
                        onSaveEdit={async (draft) => {
                          const ok = await state.update(lesson.id, draft)
                          if (ok) {
                            setEditingId((current) => clearEditingLessonId(current, lesson.id))
                            toast.success(
                              t(
                                'settings.bots.sharedLessons.updatedToast',
                                'Shared lesson updated for assigned bots.'
                              )
                            )
                          }
                        }}
                        onWithdraw={async () => {
                          const ok = await state.withdraw(lesson.id)
                          if (ok) {
                            setEditingId((current) => clearEditingLessonId(current, lesson.id))
                            toast.info(
                              t(
                                'settings.bots.sharedLessons.withdrawnToast',
                                'Shared lesson withdrawn from all bots.'
                              )
                            )
                          }
                        }}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </SettingsGroup>
    </div>
  )
}
