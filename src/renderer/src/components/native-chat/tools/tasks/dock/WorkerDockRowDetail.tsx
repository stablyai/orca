import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { workerDockClearable } from '../../../../../../../shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from './WorkerDockRow'
import type { WorkerDockRowEnding } from './worker-dock-open'

export function workerDockRowDetailCopy(
  t: Translate,
  row: Pick<WorkerDockRowView, 'state'>,
  ending: WorkerDockRowEnding,
  reason: string | null
): { reason: string | null; note: string } {
  const trimmed = ending !== 'finished' ? reason?.trim() || null : null
  if (trimmed) {
    return {
      reason: trimmed,
      note: t('components.native-chat.workerDock.endedNoChat', 'No chat is available.')
    }
  }
  if (ending === 'failed' || ending === 'unexpected') {
    return {
      reason: null,
      note: t(
        'components.native-chat.workerDock.endedNoDetails',
        'No details were recorded, and no chat is available.'
      )
    }
  }
  if (row.state === 'saving') {
    return {
      reason: null,
      note: t(
        'components.native-chat.workerDock.endedSavingNoChat',
        'Still saving its result. Try again in a moment.'
      )
    }
  }
  return {
    reason: null,
    note: t(
      'components.native-chat.workerDock.endedFinishedNoChat',
      'This run has ended, and no chat is available.'
    )
  }
}

export function workerDockRowDetailAnnouncement(
  t: Translate,
  row: Pick<WorkerDockRowView, 'state'> | undefined,
  detail: { ending: WorkerDockRowEnding; reason: string | null } | null | undefined
): string {
  if (!row || !detail) {
    return ''
  }
  const copy = workerDockRowDetailCopy(t, row, detail.ending, detail.reason)
  return [copy.reason, copy.note].filter(Boolean).join(' ')
}

/** Inline detail shown under an ended worker row when its host has no chat to open. */
export function WorkerDockRowDetail({
  id,
  row,
  ending,
  reason,
  pending,
  onAction,
  onRetry
}: {
  id: string
  row: WorkerDockRowView
  ending: WorkerDockRowEnding
  reason: string | null
  pending: boolean
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
  onRetry?: (row: WorkerDockRowView) => void
}) {
  const t = useTranslate()
  const [expandedFull, setExpandedFull] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const detailRef = useRef<HTMLDivElement>(null)
  const reasonRef = useRef<HTMLParagraphElement>(null)
  const copy = workerDockRowDetailCopy(t, row, ending, reason)

  useLayoutEffect(() => {
    detailRef.current
      ?.closest<HTMLElement>('[data-worker-dock-row]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [])

  useLayoutEffect(() => {
    const el = reasonRef.current
    if (!el || expandedFull) {
      return
    }
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [copy.reason, expandedFull])

  const canClear = !row.retired && workerDockClearable(row)
  // Retrying open only helps while a run is still saving its result; settled rows have no chat to open.
  const canRetry = Boolean(onRetry) && row.state === 'saving'
  const showToggle = Boolean(copy.reason) && (overflows || expandedFull)
  const showActions = showToggle || canRetry || canClear

  return (
    <div ref={detailRef} id={id} data-worker-dock-row-detail="" className="min-w-0 pb-2 pl-8 pr-2">
      {copy.reason ? (
        <>
          <p
            ref={reasonRef}
            data-worker-dock-row-reason=""
            className={cn(
              'select-text whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground',
              !expandedFull && 'line-clamp-4'
            )}
          >
            {copy.reason}
          </p>
          <p className="mt-0.5 text-2xs text-muted-foreground">{copy.note}</p>
        </>
      ) : (
        <p className="text-xs leading-relaxed text-muted-foreground">{copy.note}</p>
      )}
      {showActions ? (
        <div className="-ml-1.5 mt-1 flex flex-wrap items-center gap-1">
          {showToggle ? (
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="xs-compact"
              aria-expanded={expandedFull}
              onClick={() => setExpandedFull((prev) => !prev)}
            >
              {expandedFull
                ? t('components.native-chat.workerDock.showLess', 'Show less')
                : t('components.native-chat.workerDock.showMore', 'Show more')}
            </Button>
          ) : null}
          {canRetry ? (
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="xs-compact"
              onClick={() => onRetry?.(row)}
            >
              {t('components.native-chat.workerDock.retry', 'Retry')}
            </Button>
          ) : null}
          {canClear ? (
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="xs-compact"
              disabled={pending}
              onClick={() => onAction(row, 'clear')}
            >
              {t('components.native-chat.workerDock.clear', 'Clear')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
