import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

export const MAX_FAILURE_ROWS = 3

export type WorkspaceCleanupFailureToastRow = {
  id: string
  name: string
  shortReason: string
  rawDetail?: string
}

export function WorkspaceCleanupToastTitle({
  text,
  fullText
}: {
  text: string
  fullText?: string
}): React.JSX.Element {
  return (
    <span className="block truncate" title={fullText ?? text}>
      {text}
    </span>
  )
}

export function WorkspaceCleanupKeptToastBody({
  names
}: {
  names: readonly string[]
}): React.JSX.Element {
  const t = useTranslate()
  const visible = names.slice(0, MAX_FAILURE_ROWS)
  const hiddenCount = Math.max(0, names.length - visible.length)

  const moreLabel =
    hiddenCount > 0
      ? t('workspaceCleanup.removal.toast.moreCount', '+{{count}} more', {
          count: hiddenCount,
          defaultValue_one: '+{{count}} more'
        })
      : undefined

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {visible.map((name, index) => (
          <li key={`${name}:${index}`} className="flex min-w-0 flex-col">
            <bdi
              className="block truncate text-[13px] font-medium leading-[1.35] text-popover-foreground"
              title={name}
            >
              {name}
            </bdi>
          </li>
        ))}
      </ul>
      {moreLabel ? (
        <div className="truncate text-xs leading-[1.35] text-muted-foreground" title={moreLabel}>
          {moreLabel}
        </div>
      ) : null}
    </div>
  )
}

export function WorkspaceCleanupFailureToastBody({
  rows,
  keptSummary,
  detailsText
}: {
  rows: readonly WorkspaceCleanupFailureToastRow[]
  keptSummary?: string
  detailsText?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const panelId = useId()
  const singleRow = rows.length === 1 ? rows[0] : undefined
  const visible = singleRow ? [] : rows.slice(0, MAX_FAILURE_ROWS)
  const hiddenCount = singleRow ? 0 : Math.max(0, rows.length - visible.length)
  const moreLabel =
    hiddenCount > 0
      ? t('workspaceCleanup.removal.toast.moreCount', '+{{count}} more', {
          count: hiddenCount,
          defaultValue_one: '+{{count}} more'
        })
      : undefined

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      {singleRow ? (
        <p className="m-0 line-clamp-2 break-words text-xs leading-[1.38] text-[var(--notice-description)]">
          {singleRow.shortReason}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {visible.map((row) => (
            <li key={row.id} className="flex min-w-0 flex-col gap-0.5">
              <bdi
                className="block truncate text-[13px] font-medium leading-[1.35] text-popover-foreground"
                title={row.name}
              >
                {row.name}
              </bdi>
              <span className="line-clamp-2 break-words text-xs leading-[1.38] text-[var(--notice-description)]">
                {row.shortReason}
              </span>
            </li>
          ))}
        </ul>
      )}
      {moreLabel ? (
        <div className="truncate text-xs leading-[1.35] text-muted-foreground" title={moreLabel}>
          {moreLabel}
        </div>
      ) : null}
      {keptSummary ? (
        <div
          className="truncate border-t border-border/60 pt-1 text-xs leading-[1.35] text-muted-foreground"
          title={keptSummary}
        >
          {keptSummary}
        </div>
      ) : null}
      {detailsText ? (
        <>
          <div className="mt-0.5 flex items-center justify-start">
            <Button
              type="button"
              variant="ghost-muted-disclosure"
              size="xs"
              className="-ms-1.5"
              aria-expanded={detailsOpen}
              aria-controls={detailsOpen ? panelId : undefined}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <span>{t('workspaceCleanup.removal.toast.details', 'Details')}</span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  'size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none',
                  detailsOpen && 'rotate-180'
                )}
              />
            </Button>
          </div>
          {detailsOpen ? (
            <pre
              id={panelId}
              dir="ltr"
              tabIndex={0}
              className="scrollbar-sleek mt-0.5 max-h-32 overflow-auto rounded-md border border-border/60 bg-muted px-2.5 py-2 font-mono text-xs text-muted-foreground whitespace-pre-wrap break-words focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {detailsText}
            </pre>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
