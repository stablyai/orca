import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { workerDockClearable } from '../../../../../../../shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from './WorkerDockRow'
import type { WorkerDockExpandedDetail, WorkerDockRowEnding } from './worker-dock-open'

export function workerDockRowDetailCopy(
  t: Translate,
  row: Pick<WorkerDockRowView, 'state'>,
  ending: WorkerDockRowEnding,
  reason: string | null
): { text: string; isReason: boolean } {
  const trimmed = ending !== 'finished' ? reason?.trim() || null : null
  if (trimmed) {
    return { text: trimmed, isReason: true }
  }
  if (ending === 'failed' || ending === 'unexpected') {
    return {
      text: t('components.native-chat.workerDock.endedNoDetails', 'No failure details available.'),
      isReason: false
    }
  }
  if (row.state === 'saving') {
    return {
      text: t(
        'components.native-chat.workerDock.endedSavingNoChat',
        'Still saving. Try again soon.'
      ),
      isReason: false
    }
  }
  return {
    text: t(
      'components.native-chat.workerDock.endedFinishedNoChat',
      'Run ended; no chat available.'
    ),
    isReason: false
  }
}

export function workerDockRowDetailAnnouncement(
  t: Translate,
  row: Pick<WorkerDockRowView, 'state'> | undefined,
  detail: { ending: WorkerDockRowEnding; reason: string | null } | null | undefined
): string {
  return row && detail ? workerDockRowDetailCopy(t, row, detail.ending, detail.reason).text : ''
}

/** Inline detail shown under an ended worker row when its host has no chat to open. */
export function WorkerDockRowDetail({
  id,
  row,
  detail,
  pending,
  onAction
}: {
  id: string
  row: WorkerDockRowView
  detail: WorkerDockExpandedDetail
  pending: boolean
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
}) {
  const t = useTranslate()
  const [overflows, setOverflows] = useState(false)
  const reasonRef = useRef<HTMLParagraphElement>(null)
  const copy = workerDockRowDetailCopy(t, row, detail.ending, detail.reason)

  useLayoutEffect(() => {
    const el = reasonRef.current
    if (!el || detail.showFull) {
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
  }, [copy.text, copy.isReason, detail.showFull])

  const canClear = !row.retired && workerDockClearable(row)
  // Retrying open only helps while a run is still saving its result; settled rows have no chat to open.
  const canRetry = row.state === 'saving'
  const showToggle = copy.isReason && (overflows || detail.showFull)
  const showActions = showToggle || canRetry || canClear

  return (
    <div id={id} data-worker-dock-row-detail="" className="min-w-0 pb-2 pl-8 pr-2">
      <p
        ref={copy.isReason ? reasonRef : undefined}
        data-worker-dock-row-reason={copy.isReason ? '' : undefined}
        className={cn(
          'text-xs leading-relaxed',
          copy.isReason
            ? cn(
                'select-text whitespace-pre-wrap break-words text-foreground',
                !detail.showFull && 'line-clamp-4'
              )
            : 'text-muted-foreground'
        )}
      >
        {copy.text}
      </p>
      {showActions ? (
        <div className="-ml-1.5 mt-1 flex flex-wrap items-center gap-1">
          {showToggle ? (
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="xs-compact"
              aria-expanded={detail.showFull}
              onClick={detail.onToggleFull}
            >
              {detail.showFull
                ? t('components.native-chat.workerDock.showLess', 'Show less')
                : t('components.native-chat.workerDock.showMore', 'Show more')}
            </Button>
          ) : null}
          {canRetry ? (
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="xs-compact"
              onClick={() => detail.onRetry(row)}
            >
              {t('components.native-chat.workerDock.retry', 'Retry')}
            </Button>
          ) : null}
          {canClear ? (
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="xs-compact"
              aria-disabled={pending}
              onClick={() => {
                if (!pending) {
                  onAction(row, 'clear')
                }
              }}
            >
              {t('components.native-chat.workerDock.clear', 'Clear')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
