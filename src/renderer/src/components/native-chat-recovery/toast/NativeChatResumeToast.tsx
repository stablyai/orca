import { useId, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { ResumeFailureAction } from '../failures/native-chat-resume-failure-guidance'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import {
  resumeToastLeftOnServer,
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
  onlyName: string | undefined
): string {
  const { phase, counts } = view
  if (phase === 'offer') {
    return stoppedHeadline(view, t, machine)
  }
  if (leftForPerson(view)) {
    // Beside "M need you", a bare count keeps both outcomes whole at the narrowest width.
    return counts.resumed === 0
      ? needYouLine(view, t)
      : t('auto.components.NativeChatResumeToast.resumedCount', 'Resumed {{count}}', {
          count: counts.resumed,
          defaultValue_one: 'Resumed {{count}}'
        })
  }
  return progressLine(view, t, onlyName)
}

function didntResumeLine(view: ResumeToastView, t: Translate, machine: string): string {
  return t(
    'auto.components.NativeChatResumeToast.didntResumeOn',
    '{{count}} agents didn’t resume on {{machine}}.',
    {
      count: view.counts.total,
      machine,
      defaultValue_one: '{{count}} agent didn’t resume on {{machine}}.'
    }
  )
}

function needYouLine(view: ResumeToastView, t: Translate): string {
  return t('auto.components.NativeChatResumeToast.needYou', '{{count}} need you', {
    count: view.counts.needsYou,
    defaultValue_one: '{{count}} needs you'
  })
}

/** Agents left for the person (waiting on an approval) were never tried, so nothing failed. */
function leftForPerson({ phase, counts }: ResumeToastView): boolean {
  return phase === 'finished' && counts.failed === 0 && counts.needsYou > 0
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
        '{{count}} agents stopped when Quibo updated.',
        {
          count: counts.total,
          defaultValue_one: '{{count}} agent stopped when Quibo updated.'
        }
      )
    : t(
        'auto.components.NativeChatResumeToast.stoppedRestart',
        '{{count}} agents stopped when Quibo closed.',
        {
          count: counts.total,
          defaultValue_one: '{{count}} agent stopped when Quibo closed.'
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
  const listId = useId()
  const rowCount = view.rows.length
  const rowName = (row: ResumeToastRow): string =>
    nameFor(
      row.candidate.sessionId,
      firstLine(row.candidate.latestPrompt) ||
        t('auto.components.NativeChatResumeToast.untitled', 'Untitled agent')
    )
  const leftOnServer = resumeToastLeftOnServer(view, machineName !== undefined)
  // A lone agent the server left opens straight from the toast.
  const showDetails = resumeToastShowsDetails(view) && !(leftOnServer && rowCount === 1)
  // Two lines, so a long machine name wraps instead of being cut.
  const stacked = view.phase === 'offer' || leftOnServer
  const onlyRow = rowCount === 1 ? view.rows[0] : undefined
  const namesAgent = onlyRow !== undefined && !stacked && !leftForPerson(view)
  const title =
    leftOnServer && machineName !== undefined
      ? didntResumeLine(view, t, machineName)
      : headline(view, t, machineName, namesAgent ? rowName(onlyRow) : undefined)
  const showResume = view.phase === 'offer' && view.resumable.length > 0
  const needYou = leftForPerson(view) && view.counts.resumed > 0 ? needYouLine(view, t) : undefined
  const retryIds = leftOnServer ? view.resumable : view.retryable
  const showRetry = view.phase === 'finished' && retryIds.length > 0
  const showDismissAll = onDismissAll !== undefined && view.phase === 'offer'
  const openOnly =
    leftOnServer && onlyRow !== undefined && onlyRow.candidate.surface !== 'terminal'
      ? onlyRow
      : undefined
  const detailsButton = showDetails && (
    <Button
      variant={stacked ? 'ghost' : 'ghost-muted-disclosure'}
      size={stacked ? 'xs' : 'xs-compact'}
      className={stacked && !showResume && !showRetry ? '-ml-2' : undefined}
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
      className="relative w-full rounded-lg border border-border bg-popover text-popover-foreground shadow-floating"
    >
      <NoticeCloseButton
        label={t('auto.components.NativeChatResumeToast.close', 'Close')}
        onClick={onClose}
      />
      <div
        className={`flex min-w-0 py-2 pl-3 ${!stacked && showDetails ? 'pr-5' : 'pr-3'} ${stacked ? 'items-start gap-2' : 'items-center gap-1.5'}`}
      >
        <span className={`inline-flex shrink-0 ${stacked ? 'mt-0.5' : 'mr-0.5'}`}>
          <HeadlineIcon view={view} />
        </span>
        <div className="min-w-0 flex-1">
          {/* The status line is what changes, so it alone is announced; it stays mounted across phases. */}
          <div role="status">
            {stacked ? (
              <p
                id={titleId}
                className="text-[13px] leading-snug font-medium break-keep [overflow-wrap:anywhere]"
              >
                {title}
              </p>
            ) : (
              <p
                id={titleId}
                className="@container flex min-w-0 items-baseline gap-1.5 text-[13px] leading-snug font-medium"
              >
                <span
                  className={
                    namesAgent || needYou ? 'min-w-0 truncate' : 'max-w-full shrink-0 truncate'
                  }
                  title={machineName ? `${title} · ${machineName}` : title}
                >
                  {title}
                </span>
                {/* Who still needs the person matters most, so it never gives way. */}
                {needYou && (
                  <span className="shrink-0 font-normal whitespace-nowrap text-muted-foreground">
                    {needYou}
                  </span>
                )}
                {/* A server's name yields first: capped beside a name, only announced where it can't be read. */}
                {machineName && (
                  <span
                    className={
                      needYou
                        ? 'sr-only'
                        : `sr-only min-w-0 truncate font-normal text-muted-foreground @[13rem]:not-sr-only @[13rem]:overflow-hidden @[13rem]:whitespace-nowrap ${namesAgent ? 'max-w-[40%] shrink-0' : ''}`
                    }
                    title={machineName}
                  >
                    {machineName}
                  </span>
                )}
              </p>
            )}
            {view.phase === 'offer' && (
              <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                {t(
                  'auto.components.NativeChatResumeToast.promptsNotResent',
                  'Resuming won’t send your prompts again.'
                )}
              </p>
            )}
            {leftOnServer && onlyRow && (
              <p className="mt-0.5 truncate text-xs leading-snug text-muted-foreground">
                {rowName(onlyRow)}
              </p>
            )}
          </div>
          {stacked && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {showResume && (
                <Button variant="theme-accent" size="xs" onClick={() => onResume(view.resumable)}>
                  {t('auto.components.NativeChatResumeToast.resume', 'Resume')}
                </Button>
              )}
              {leftOnServer && showRetry && (
                <Button variant="theme-accent" size="xs" onClick={() => onResume(retryIds)}>
                  {t('auto.components.NativeChatResumeToast.retry', 'Retry')}
                </Button>
              )}
              {openOnly && (
                <Button
                  variant="ghost"
                  size="xs"
                  className={showRetry ? undefined : '-ml-2'}
                  onClick={() => onRowAction('open', openOnly.candidate.sessionId)}
                >
                  {t('auto.components.NativeChatResumeToast.open', 'Open')}
                </Button>
              )}
              {detailsButton}
            </div>
          )}
        </div>
        {!stacked && showRetry && (
          <Button variant="theme-accent" size="xs-compact" onClick={() => onResume(retryIds)}>
            {t('auto.components.NativeChatResumeToast.retry', 'Retry')}
          </Button>
        )}
        {!stacked && detailsButton}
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
            brief={leftOnServer}
            onRowAction={onRowAction}
          />
          {(showDismissAll || (view.startedBy === 'launch' && !leftOnServer)) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-2 text-xs text-muted-foreground">
              {view.startedBy === 'launch' && !leftOnServer && (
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
