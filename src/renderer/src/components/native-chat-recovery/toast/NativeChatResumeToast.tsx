import { useId, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { ResumeFailureAction } from '../failures/native-chat-resume-failure-guidance'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import {
  resumeToastShowsDetails,
  type ResumeToastRow,
  type ResumeToastView
} from './native-chat-resume-toast-view'
import { NativeChatResumeToastList } from './NativeChatResumeToastList'

export type NativeChatResumeToastProps = {
  view: ResumeToastView
  /** Set for a paired server; its chats are named with the machine. */
  machineName?: string
  listedAt: number
  nameFor: (sessionId: string, fallback: string) => string
  /** The bot whose chat a row is, named on its row; none outside a bot's home. */
  botFor?: (candidate: ResumeCandidate) => Bot | null
  defaultExpanded?: boolean
  onResume: (sessionIds: readonly string[]) => void
  onRowAction: (action: ResumeFailureAction, sessionId: string) => void
  /** Opening the list keeps the report until it is closed. */
  onDetailsOpened?: () => void
  /** Local only: deletes the durable offer. A server's chats can only be hidden by closing. */
  onDismissAll?: () => void
  onOpenSettings: () => void
  onClose: () => void
}

/** Offer lines say why the agents stopped; the rest are one line, naming a lone agent. */
function headline(
  view: ResumeToastView,
  t: Translate,
  machine: string | undefined,
  onlyName: string | undefined,
  waiting: string | undefined
): string {
  const { phase, counts } = view
  if (phase === 'offer') {
    return stoppedHeadline(view, t, machine)
  }
  if (waiting !== undefined && counts.failed === 0) {
    return counts.resumed === 0
      ? waiting
      : t('auto.components.NativeChatResumeToast.resumedCount', 'Resumed {{count}}', {
          count: counts.resumed,
          defaultValue_one: 'Resumed {{count}}'
        })
  }
  return progressLine(view, t, onlyName)
}

/** Non-failed chats left for the person in a finished run: never tried, so nothing failed. */
function waitingLabel(view: ResumeToastView, t: Translate): string | undefined {
  if (view.phase !== 'finished') {
    return undefined
  }
  const count = view.counts.needsYou - view.counts.failed
  if (count <= 0) {
    return undefined
  }
  if (view.counts.waitingApproval === count) {
    return t(
      'auto.components.NativeChatResumeToast.waitingApproval',
      '{{count}} waiting for approval',
      {
        count,
        defaultValue_one: '{{count}} waiting for approval'
      }
    )
  }
  return t('auto.components.NativeChatResumeToast.needYou', '{{count}} need you', {
    count,
    defaultValue_one: '{{count}} needs you'
  })
}

function progressLine(view: ResumeToastView, t: Translate, onlyName: string | undefined): string {
  const { phase, counts } = view
  const name = { name: onlyName }
  if (phase === 'resuming') {
    return onlyName !== undefined
      ? t('auto.components.NativeChatResumeToast.resumingOne', 'Resuming {{name}}…', name)
      : t('auto.components.NativeChatResumeToast.resuming', 'Resuming {{count}} agents…', {
          count: counts.resuming,
          defaultValue_one: 'Resuming {{count}} agent…'
        })
  }
  if (counts.failed > 0) {
    return onlyName !== undefined
      ? t('auto.components.NativeChatResumeToast.failedOne', 'Couldn’t resume {{name}}', name)
      : t(
          'auto.components.NativeChatResumeToast.failedSome',
          'Resume failed: {{count}}/{{total}}',
          {
            count: counts.failed,
            total: counts.total,
            defaultValue_one: 'Resume failed: {{count}}/{{total}}'
          }
        )
  }
  return onlyName !== undefined
    ? t('auto.components.NativeChatResumeToast.resumedOne', 'Resumed {{name}}', name)
    : t('auto.components.NativeChatResumeToast.resumedMany', 'Resumed {{count}} agents', {
        count: counts.resumed,
        defaultValue_one: 'Resumed {{count}} agent'
      })
}

function stoppedHeadline(view: ResumeToastView, t: Translate, machineName?: string): string {
  const { counts } = view
  if (machineName) {
    return t(
      'auto.components.NativeChatResumeToast.stoppedOn',
      '{{count}} agents stopped on {{machine}}.',
      {
        count: counts.total,
        machine: machineName,
        defaultValue_one: '{{count}} agent stopped on {{machine}}.'
      }
    )
  }
  return view.interruptedByUpdate
    ? t(
        'auto.components.NativeChatResumeToast.stoppedUpdate',
        '{{count}} agents stopped when Orca updated.',
        {
          count: counts.total,
          defaultValue_one: '{{count}} agent stopped when Orca updated.'
        }
      )
    : t(
        'auto.components.NativeChatResumeToast.stoppedRestart',
        '{{count}} agents stopped when Orca closed.',
        {
          count: counts.total,
          defaultValue_one: '{{count}} agent stopped when Orca closed.'
        }
      )
}

function HeadlineIcon({ view }: { view: ResumeToastView }): React.JSX.Element {
  if (view.phase === 'resuming') {
    return (
      <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
    )
  }
  if (view.counts.needsYou > 0) {
    return <AlertCircle className="size-4 shrink-0 text-status-warning" />
  }
  if (view.phase === 'finished') {
    return <CheckCircle2 className="size-4 shrink-0 text-status-success" />
  }
  return <RotateCcw className="size-4 shrink-0 text-muted-foreground" />
}

/** The resume-on-restart report: one line once resuming starts, any other agents behind Details. */
export function NativeChatResumeToast({
  view,
  machineName,
  listedAt,
  nameFor,
  botFor,
  defaultExpanded = false,
  onResume,
  onRowAction,
  onDetailsOpened,
  onDismissAll,
  onOpenSettings,
  onClose
}: NativeChatResumeToastProps): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(defaultExpanded)
  const titleId = useId()
  const subtitleId = useId()
  const listId = useId()
  const rowCount = view.rows.length
  const showDetails = resumeToastShowsDetails(view)
  const rowName = (row: ResumeToastRow): string =>
    nameFor(
      row.candidate.sessionId,
      firstLine(row.candidate.latestPrompt) ||
        t('auto.components.NativeChatResumeToast.untitled', 'Untitled agent')
    )
  const offering = view.phase === 'offer'
  const waiting = waitingLabel(view, t)
  const onlyRow = rowCount === 1 ? view.rows[0] : undefined
  const namesAgent = onlyRow !== undefined && !offering && waiting === undefined
  const title = headline(view, t, machineName, namesAgent ? rowName(onlyRow) : undefined, waiting)
  const showResume = offering && view.resumable.length > 0
  const onlyWaiting = waiting !== undefined && view.counts.failed === 0 && view.counts.resumed === 0
  const subtitleWaiting = onlyWaiting ? undefined : waiting
  const subtitleHost = offering ? undefined : machineName || undefined
  const subtitle = [subtitleHost, subtitleWaiting].filter(Boolean).join(' · ') || undefined
  const showRetry = view.phase === 'finished' && view.retryable.length > 0
  const showDismissAll = onDismissAll !== undefined && offering
  const detailsButton = showDetails && (
    <Button
      variant={offering ? 'ghost' : 'ghost-muted-disclosure'}
      size={offering ? 'xs' : 'xs-compact'}
      className={offering && !showResume ? '-ml-2' : undefined}
      aria-expanded={expanded}
      aria-controls={listId}
      onClick={() => {
        if (!expanded) {
          onDetailsOpened?.()
        }
        setExpanded(!expanded)
      }}
    >
      {t('auto.components.NativeChatResumeToast.details', 'Details')}
    </Button>
  )
  return (
    <section
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
      className="relative w-full rounded-lg border border-border bg-popover text-popover-foreground shadow-floating"
    >
      <NoticeCloseButton
        label={t('auto.components.NativeChatResumeToast.close', 'Close')}
        onClick={onClose}
      />
      <div
        className={`flex min-w-0 items-start py-2 pl-3 ${!offering && showDetails ? 'pr-5' : 'pr-3'} ${offering ? 'gap-2' : 'gap-1.5'}`}
      >
        <span className={`inline-flex shrink-0 ${offering ? 'mt-0.5' : 'mt-px mr-0.5'}`}>
          <HeadlineIcon view={view} />
        </span>
        <div
          className={
            offering
              ? 'min-w-0 flex-1'
              : 'flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5'
          }
        >
          {/* The status line is what changes, so it alone is announced; it stays mounted across phases. */}
          <div
            role="status"
            className={offering ? undefined : 'max-w-full min-w-0 shrink-0 grow-[9999] basis-auto'}
          >
            {offering ? (
              <p
                id={titleId}
                className="text-[13px] leading-snug font-medium break-keep [overflow-wrap:anywhere]"
              >
                {title}
              </p>
            ) : (
              <p
                id={titleId}
                className="truncate text-[13px] leading-snug font-medium"
                title={title}
              >
                {title}
              </p>
            )}
            {offering ? (
              <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                {t(
                  'auto.components.NativeChatResumeToast.promptsNotResent',
                  'Resuming won’t send your prompts again.'
                )}
              </p>
            ) : (
              subtitle && (
                <p
                  id={subtitleId}
                  className="mt-0.5 flex min-w-0 items-baseline gap-1 text-2xs leading-tight text-muted-foreground"
                  title={subtitle}
                >
                  {subtitleHost && <span className="min-w-0 truncate">{subtitleHost}</span>}
                  {subtitleHost && subtitleWaiting && (
                    <span aria-hidden="true" className="shrink-0">
                      ·
                    </span>
                  )}
                  {subtitleWaiting && (
                    <span className="max-w-full shrink-0 truncate">{subtitleWaiting}</span>
                  )}
                </p>
              )
            )}
          </div>
          {offering ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {showResume && (
                <Button variant="theme-accent" size="xs" onClick={() => onResume(view.resumable)}>
                  {t('auto.components.NativeChatResumeToast.resume', 'Resume')}
                </Button>
              )}
              {detailsButton}
            </div>
          ) : (
            (showRetry || showDetails) && (
              <div className="inline-flex shrink-0 items-center gap-1.5">
                {showRetry && (
                  <Button
                    variant="theme-accent"
                    size="xs-compact"
                    onClick={() => onResume(view.retryable)}
                  >
                    {t('auto.components.NativeChatResumeToast.retry', 'Retry')}
                  </Button>
                )}
                {detailsButton}
              </div>
            )
          )}
        </div>
      </div>
      {showDetails && (
        <div
          id={listId}
          hidden={!expanded}
          className="overflow-hidden rounded-b-lg border-t border-border"
        >
          <NativeChatResumeToastList
            view={view}
            expanded={expanded}
            rowName={rowName}
            botFor={botFor}
            listedAt={listedAt}
            remote={machineName !== undefined}
            onRowAction={onRowAction}
          />
          {(showDismissAll || view.startedBy === 'launch') && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-2 text-xs text-muted-foreground">
              {view.startedBy === 'launch' && (
                <span>
                  {t(
                    'auto.components.NativeChatResumeToast.resumedAutomatically',
                    'Resumed automatically.'
                  )}{' '}
                  <Button variant="link" size="inlineText" onClick={onOpenSettings}>
                    {t(
                      'auto.components.NativeChatResumeToast.changeInSettings',
                      'Change in Settings'
                    )}
                  </Button>
                </span>
              )}
              {showDismissAll && (
                <Button variant="link" size="inlineText" onClick={onDismissAll}>
                  {t('auto.components.NativeChatResumeToast.dismissAll', 'Dismiss all')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0]?.trim() ?? ''
}
