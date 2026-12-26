import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { restartActivityOnlyWaitsOnPerson } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-activity'
import { resumeFailureGuidance } from '../failures/native-chat-resume-failure-guidance'
import { resumeActivityLabel } from '../tree/native-chat-resume-activity-label'
import type { ResumeToastRow } from './native-chat-resume-toast-view'

/** Rows shown before "Show all"; the rest render only on request. */
const FIRST_ROWS = 5

const ROW = 'flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left'
const QUIET =
  'w-full rounded-md py-1.5 pr-2 pl-8 text-left text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

export function NativeChatResumeToastList({
  rows,
  rowName,
  onOpen,
  onDismiss,
  onDismissAll
}: {
  rows: readonly ResumeToastRow[]
  rowName: (row: ResumeToastRow) => string
  onOpen: (sessionId: string) => void
  onDismiss?: (sessionId: string) => void
  onDismissAll?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [showAll, setShowAll] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const revealAll = (): void => {
    flushSync(() => setShowAll(true))
    // The button just left, so focus the first newly shown row that opens, or what follows it;
    // failing both (terminal rows only), the last row that opens, else the list itself.
    const root = rootRef.current
    const target =
      root?.querySelector<HTMLElement>(
        `li:nth-child(n+${FIRST_ROWS + 1}) > button, :scope > button`
      ) ??
      [...(root?.querySelectorAll<HTMLElement>('li > button') ?? [])].at(-1) ??
      root?.querySelector<HTMLElement>('ul')
    target?.focus()
  }
  const shown = showAll ? rows : rows.slice(0, FIRST_ROWS)
  return (
    // Sonner starts a swipe on any pointerdown that is not on a button, which would drag the
    // report away while scrolling the list; the list keeps its pointer events to itself.
    <div ref={rootRef} onPointerDown={(event) => event.stopPropagation()}>
      <ul
        tabIndex={-1}
        aria-label={t('auto.components.NativeChatResumeToast.listLabel', 'Agents')}
        className={showAll ? 'scrollbar-sleek max-h-64 overflow-y-auto' : undefined}
      >
        {shown.map((row) => {
          const dismiss = dismissible(row) ? onDismiss : undefined
          return (
            <li key={row.candidate.sessionId} className="group/agent relative">
              <Row row={row} name={rowName(row)} dismissible={!!dismiss} onOpen={onOpen} />
              {dismiss && (
                <DismissButton
                  name={rowName(row)}
                  onDismiss={() => dismiss(row.candidate.sessionId)}
                />
              )}
            </li>
          )
        })}
      </ul>
      {rows.length > shown.length && (
        <button type="button" className={QUIET} onClick={revealAll}>
          {t('auto.components.NativeChatResumeToast.showAll', 'Show all {{total}}', {
            total: rows.length
          })}
        </button>
      )}
      {onDismissAll && (
        <button type="button" className={QUIET} onClick={onDismissAll}>
          {t('auto.components.NativeChatResumeToast.dismissAll', 'Dismiss all')}
        </button>
      )}
    </div>
  )
}

/** Failed, or waiting on the person: that holds for a report reopened after closing too. */
function dismissible(row: ResumeToastRow): boolean {
  return (
    !row.openOnly &&
    (row.state === 'needs-you' || restartActivityOnlyWaitsOnPerson(row.candidate.activity))
  )
}

/** Takes the chevron's place while its row is hovered or focused, and always on touch. */
function DismissButton({
  name,
  onDismiss
}: {
  name: string
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.NativeChatResumeToast.dismiss', 'Dismiss')
  return (
    <span className="absolute inset-y-0 right-0.75 my-auto flex h-fit can-hover:opacity-0 group-hover/agent:opacity-100 group-focus-within/agent:opacity-100">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted-inset"
            size="icon-xs"
            aria-label={`${label}: ${name}`}
            onClick={(event) => {
              // A dismissed row leaves, so a double-click's second click can land on another agent.
              if (event.detail > 1) {
                return
              }
              // This button leaves with its row; keep keyboard focus in the report.
              event.currentTarget.closest('ul')?.focus()
              onDismiss()
            }}
          >
            <X />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}

function Row({
  row,
  name,
  dismissible,
  onOpen
}: {
  row: ResumeToastRow
  name: string
  dismissible: boolean
  onOpen: (sessionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const reason = row.openOnly
    ? t('auto.components.NativeChatResumeFailureGuidance.fallbackShort', 'Couldn’t resume.')
    : row.failure
      ? resumeFailureGuidance(row.failure, t).text
      : row.state === 'needs-you' || row.state === 'stopped'
        ? resumeActivityLabel(row.candidate.activity, t)?.summary
        : undefined
  const body = (
    <>
      <span className="inline-flex size-4 shrink-0 items-center justify-center self-center">
        {row.state === 'stopped' && (
          // A plain dot: an empty circle would read as a checkbox.
          <span
            role="img"
            aria-label={t('auto.components.NativeChatResumeToast.stateStopped', 'Stopped')}
            className="size-1.5 rounded-full bg-muted-foreground/60"
          />
        )}
      </span>
      <span className="min-w-0 flex-1 text-xs leading-snug">
        <span className="block truncate text-foreground" title={name}>
          {name}
        </span>
        {reason && (
          <span className="block truncate text-muted-foreground" title={reason}>
            {reason}
          </span>
        )}
      </span>
    </>
  )
  // A terminal worker's chat has no chat view to open; its coordinator already heard it stopped.
  if (row.candidate.surface === 'terminal') {
    return <div className={cn(ROW, dismissible && 'pr-8')}>{body}</div>
  }
  return (
    <button
      type="button"
      className={`${ROW} hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
      onClick={() => onOpen(row.candidate.sessionId)}
    >
      {body}
      <ChevronRight
        aria-hidden="true"
        className={cn(
          'size-3.5 shrink-0 self-center text-muted-foreground',
          dismissible &&
            'not-can-hover:invisible group-hover/agent:invisible group-focus-within/agent:invisible'
        )}
      />
    </button>
  )
}
