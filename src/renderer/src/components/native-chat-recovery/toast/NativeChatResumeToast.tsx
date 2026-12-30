import { useId, useState } from 'react'
import { AlertCircle, CheckCircle2, ChevronDown, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { ResumeToastRow, ResumeToastView } from './native-chat-resume-toast-view'
import { NativeChatResumeToastList } from './NativeChatResumeToastList'

export type NativeChatResumeToastProps = {
  view: ResumeToastView
  /** Set for a paired server; its chats are named with the machine. */
  machineName?: string
  nameFor: (sessionId: string, fallback: string) => string
  defaultExpanded?: boolean
  onResume: (sessionIds: readonly string[]) => void
  onOpen: (sessionId: string) => void
  /** Local only: deletes the durable offer. A server's chats can only be hidden by closing. */
  onDismiss?: (sessionId: string) => void
  onDismissAll?: () => void
  onClose: () => void
}

/** Agents left for the person (waiting on an approval) were never tried, so nothing failed. */
function leftForPerson({ phase, counts }: ResumeToastView): boolean {
  return phase === 'finished' && counts.failed === 0 && counts.needsYou > 0
}

/** One line for the whole report, naming a lone agent once anything was tried. */
function headline(view: ResumeToastView, t: Translate, onlyName: string | undefined): string {
  const { phase, counts } = view
  const name = { name: onlyName }
  if (phase === 'offer') {
    return t('auto.components.NativeChatResumeToast.stopped', '{{count}} agents stopped', {
      count: counts.total,
      defaultValue_one: '{{count}} agent stopped'
    })
  }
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
      : t('auto.components.NativeChatResumeToast.failedCount', '{{count}} agents didn’t resume', {
          count: counts.failed,
          defaultValue_one: '{{count}} agent didn’t resume'
        })
  }
  if (leftForPerson(view)) {
    return counts.waitingApproval === counts.needsYou
      ? t(
          'auto.components.NativeChatResumeToast.waitingApproval',
          '{{count}} waiting for approval',
          { count: counts.waitingApproval, defaultValue_one: '{{count}} waiting for approval' }
        )
      : t('auto.components.NativeChatResumeToast.needYou', '{{count}} need you', {
          count: counts.needsYou,
          defaultValue_one: '{{count}} needs you'
        })
  }
  return onlyName !== undefined
    ? t('auto.components.NativeChatResumeToast.resumedOne', 'Resumed {{name}}', name)
    : t('auto.components.NativeChatResumeToast.agentsResumed', '{{count}} agents resumed', {
        count: counts.resumed,
        defaultValue_one: '{{count}} agent resumed'
      })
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

/** The resume-on-restart report: one line with at most one action; the title opens the agents. */
export function NativeChatResumeToast({
  view,
  machineName,
  nameFor,
  defaultExpanded = false,
  onResume,
  onOpen,
  onDismiss,
  onDismissAll,
  onClose
}: NativeChatResumeToastProps): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(defaultExpanded)
  const titleId = useId()
  const listId = useId()
  const machineId = useId()
  const offering = view.phase === 'offer'
  const rowName = (row: ResumeToastRow): string =>
    nameFor(
      row.candidate.sessionId,
      firstLine(row.candidate.latestPrompt) ||
        t('auto.components.NativeChatResumeToast.untitled', 'Untitled agent')
    )
  const onlyRow = view.rows.length === 1 ? view.rows[0] : undefined
  const namesAgent = onlyRow !== undefined && !offering && !leftForPerson(view)
  const title = headline(view, t, namesAgent ? rowName(onlyRow) : undefined)
  // Resumed agents need nothing more, so once resuming starts only the rest are listed.
  const listed = offering ? view.rows : view.rows.filter((row) => row.state !== 'resumed')
  // A lone agent the title already names lists nothing new, unless it needs the person.
  const hasList = listed.length > 0 && (!namesAgent || onlyRow?.state === 'needs-you')
  const action = offering
    ? { ids: view.resumable, label: t('auto.components.NativeChatResumeToast.resume', 'Resume') }
    : view.phase === 'finished'
      ? {
          ids: view.retryable,
          label: t('auto.components.NativeChatResumeToast.retry', 'Retry')
        }
      : null
  // The word joiner keeps the chevron on the last word's line instead of wrapping alone.
  const chevron = hasList && (
    <span className="whitespace-nowrap">
      {'\u2060'}
      <ChevronDown
        aria-hidden="true"
        className={`ml-1 inline size-3.5 shrink-0 align-[-2px] text-muted-foreground transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
      />
    </span>
  )
  // A count title wraps rather than truncate in any language, chevron after its last word; a lone
  // agent's name, which can be a whole prompt, stays on one line with the full title on hover.
  const titleText = namesAgent ? (
    <span className="flex min-w-0 items-center" title={title}>
      <span id={titleId} className="min-w-0 truncate">
        {title}
      </span>
      {chevron}
    </span>
  ) : (
    <span id={titleId} className="break-words">
      {title}
      {chevron}
    </span>
  )
  return (
    <section
      aria-labelledby={titleId}
      className="relative w-full rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-floating"
      // A dismissal shifts the report, so a double-click's second click can land on another action.
      onClickCapture={(event) => event.detail > 1 && event.stopPropagation()}
    >
      <NoticeCloseButton
        label={t('auto.components.NativeChatResumeToast.close', 'Close')}
        onClick={onClose}
      />
      <div className="flex min-w-0 items-center gap-2 py-1 pr-4 pl-2">
        <HeadlineIcon view={view} />
        {/* The status line is what changes, so it alone is announced; it stays mounted across phases. */}
        <div role="status" className="min-w-0 flex-1 text-[13px] leading-snug font-medium">
          {hasList ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={listId}
              aria-describedby={machineName ? machineId : undefined}
              className="max-w-full rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setExpanded(!expanded)}
            >
              {titleText}
            </button>
          ) : (
            <p>{titleText}</p>
          )}
          {machineName && (
            <p
              id={machineId}
              className="truncate text-xs font-normal text-muted-foreground"
              title={machineName}
            >
              {machineName}
            </p>
          )}
        </div>
        {action && action.ids.length > 0 && (
          <Button variant="theme-accent" size="xs" onClick={() => onResume(action.ids)}>
            {action.label}
          </Button>
        )}
      </div>
      {hasList && (
        <Collapse id={listId} open={expanded}>
          {/* Mounted only while open or closing, so a closed report over hundreds of agents renders no rows. */}
          <NativeChatResumeToastList
            rows={listed}
            rowName={rowName}
            onOpen={onOpen}
            // A dismissal waits for a resume in flight.
            onDismiss={view.phase === 'resuming' ? undefined : onDismiss}
            onDismissAll={offering ? onDismissAll : undefined}
          />
        </Collapse>
      )}
    </section>
  )
}

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0]?.trim() ?? ''
}
