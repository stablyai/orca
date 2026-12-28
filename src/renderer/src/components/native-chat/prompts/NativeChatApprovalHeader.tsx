// @protected-copy: drawn inside the approval card's SecuritySurface.
import type React from 'react'
import { ShieldQuestion, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatPromptCollapseToggle } from './NativeChatPromptCollapse'

/** An approval's title, the worker that asked, and the way out: Cancel, else Not now or the fold toggle. */
export function NativeChatApprovalHeader({
  title,
  worker,
  quiet,
  joined,
  stacked,
  isSubmitting,
  onCancel,
  onCollapse
}: {
  title: string
  worker: { name: string; onOpen: () => void } | undefined
  quiet: boolean
  joined: boolean
  stacked: boolean
  isSubmitting: boolean
  onCancel: (() => void) | undefined
  onCollapse: (() => void) | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const wayOut = onCancel ? (
    <button
      type="button"
      onClick={onCancel}
      aria-label={t('components.native-chat.approval.cancel', 'Cancel')}
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        quiet
          ? 'text-chat-foreground-faint hover:bg-chat-foreground/5 hover:text-chat-foreground'
          : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
      )}
    >
      <X className={quiet ? 'size-3.5' : 'size-4'} />
    </button>
  ) : onCollapse && joined ? (
    <button
      type="button"
      onClick={onCollapse}
      disabled={isSubmitting}
      className="min-h-11 shrink-0 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {t('components.native-chat.workerDock.notNow', 'Not now')}
    </button>
  ) : onCollapse ? (
    <NativeChatPromptCollapseToggle expanded disabled={isSubmitting} onToggle={onCollapse} />
  ) : null
  return (
    <div
      data-native-chat-dock-pinned={stacked ? undefined : ''}
      className={cn(
        'native-chat-approval-header grid min-h-6 shrink-0 items-start gap-x-2',
        wayOut ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[auto_minmax(0,1fr)]'
      )}
    >
      <ShieldQuestion
        className="mt-0.75 size-4.5 shrink-0 text-(--needs-you-text) [&>path:first-child]:fill-current [&>path:not(:first-child)]:stroke-card [&>path:not(:first-child)]:stroke-[2.6]"
        aria-hidden
      />
      {/* The dock already says who waits above a joined card. */}
      {joined ? null : (
        <span
          data-native-chat-approval-label
          className="hidden truncate py-1 text-xs font-semibold text-(--needs-you-text)"
        >
          {t('components.native-chat.approval.needsApproval', 'Needs your approval')}
        </span>
      )}
      <div data-native-chat-approval-request className="col-start-2 row-start-1 min-w-0">
        <p
          className={cn(
            'scrollbar-sleek scrollbar-sleek-persistent max-h-[4lh] overflow-y-auto text-pretty wrap-anywhere py-0.5 text-sm font-semibold',
            quiet ? 'text-chat-foreground-strong' : 'text-foreground'
          )}
        >
          {title}
        </p>
        {worker ? (
          <p
            className={cn(
              'flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs',
              quiet ? 'text-chat-foreground-faint' : 'mt-0.5 text-muted-foreground'
            )}
          >
            <span className="scrollbar-sleek max-h-[3lh] overflow-y-auto text-pretty wrap-anywhere">
              {t('components.native-chat.approval.worker', 'Worker · {{name}}', {
                name: worker.name
              })}
            </span>
            <button
              type="button"
              onClick={worker.onOpen}
              className={cn(
                'max-w-full rounded-sm text-left font-medium underline decoration-dotted underline-offset-2 wrap-anywhere hover:decoration-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                quiet ? 'text-chat-foreground' : 'text-foreground'
              )}
            >
              {t('components.native-chat.approval.openWorker', 'Open worker')}
            </button>
          </p>
        ) : null}
      </div>
      {wayOut ? <div className="col-start-3 row-start-1">{wayOut}</div> : null}
    </div>
  )
}
