import { useRef } from 'react'
import { CheckIcon, TriangleAlertIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NoticeCloseButton } from '@/components/ui/notice-close-button'
import { useToastHeightChange } from '@/components/ui/toast-height-change'
import type { StaleBaseCardCopy } from './stale-base-fetch-copy'

export type StaleBaseCardRetry = {
  labels: { idle: string; busy: string }
  busy: boolean
  onClick: () => void
}

function RetryButton({ labels, busy, onClick }: StaleBaseCardRetry): React.JSX.Element {
  const label = busy ? labels.busy : labels.idle
  return (
    <Button
      type="button"
      variant="secondary"
      size="xs-notice"
      className="ml-auto shrink-0 self-end"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={onClick}
    >
      {/* Both labels share one cell, so the swap never changes the button's width. */}
      <span className="grid">
        <span className="invisible [grid-area:1/1]" aria-hidden="true">
          {busy ? labels.idle : labels.busy}
        </span>
        <span className="[grid-area:1/1]">{label}</span>
      </span>
    </Button>
  )
}

/** What happened, what it means for the workspace, and what to do about it. */
export function StaleBaseFetchCard({
  tone,
  copy,
  retry,
  closeLabel,
  onClose,
  onResize
}: {
  tone: 'warning' | 'success'
  copy: StaleBaseCardCopy
  retry?: StaleBaseCardRetry
  closeLabel: string
  onClose: () => void
  onResize: () => void
}): React.JSX.Element {
  const cardRef = useRef<HTMLDivElement>(null)
  useToastHeightChange(cardRef, onResize)
  const Icon = tone === 'success' ? CheckIcon : TriangleAlertIcon
  return (
    <div
      ref={cardRef}
      data-toast-card
      className="relative flex w-full gap-2.5 rounded-[var(--radius)] border border-[var(--notice-border)] bg-[var(--notice-surface)] p-3.5 text-[13px] leading-5 text-popover-foreground shadow-notice"
    >
      <NoticeCloseButton label={closeLabel} onClick={onClose} />
      <Icon
        className={`mt-0.5 size-4 shrink-0 ${tone === 'success' ? 'text-status-success' : ''}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="font-semibold [overflow-wrap:anywhere]">{copy.title}</p>
        {copy.impact ? <p className="text-muted-foreground">{copy.impact}</p> : null}
        {copy.gitOutput ? (
          <p className="mt-2 select-text rounded-md bg-muted px-2 py-1.5 font-mono text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {copy.gitOutput}
          </p>
        ) : null}
        {copy.nextStep || retry ? (
          <div className="mt-1.5 flex items-center gap-3">
            {copy.nextStep ? (
              <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{copy.nextStep}</p>
            ) : null}
            {retry ? <RetryButton {...retry} /> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
