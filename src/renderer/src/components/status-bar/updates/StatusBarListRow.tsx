import React, { useId } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export type StatusBarListRowAction = Readonly<{
  label: string
  spokenLabel?: string
  title?: string
  disabled?: boolean
  onClick: (event: React.MouseEvent) => void
}>

export function StatusBarListRow(row: {
  icon: React.ReactNode
  name: React.ReactNode
  detail?: string
  /** Names the row in its controls, so repeated buttons stay distinct for assistive tech. */
  target: string
  version?: string | null
  versionTitle?: string
  status?: React.ReactNode
  failed?: boolean
  onShowFailure?: () => void
  aside?: React.ReactNode
  action?: StatusBarListRowAction | null
}): React.JSX.Element {
  const { name, detail, action, status, version, onShowFailure } = row
  const t = useTranslate()
  const detailId = useId()
  const named = (label: string): string =>
    t('statusBar.attention.actionFor', '{{action}}, {{name}}', { action: label, name: row.target })
  return (
    <div className="col-span-full grid min-h-12 grid-cols-subgrid items-center py-1 ps-2 pe-1.5">
      <span className="flex size-4 items-center justify-center">{row.icon}</span>
      <div className={cn('flex min-w-0 items-center gap-1', !action && 'col-span-2')}>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 text-[13px] leading-[18px]">
            {typeof name === 'string' ? (
              <span title={detail || name} className="truncate">
                {name}
              </span>
            ) : (
              name
            )}
            <span id={detailId} className="sr-only">
              {detail}
            </span>
          </div>
          <div className="flex flex-wrap gap-x-[7px] text-xs text-muted-foreground tabular-nums">
            {version ? (
              <span dir="ltr" title={row.versionTitle ?? version} className="max-w-full truncate">
                {version}
              </span>
            ) : null}
            <span dir="auto" className={cn(row.failed && 'text-destructive')}>
              {onShowFailure ? (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={typeof status === 'string' ? named(status) : undefined}
                  title={t('agentCliUpdate.showErrorDetails', 'Show error details')}
                  className="cursor-pointer rounded-[3px] text-start underline decoration-current/45 underline-offset-3 hover:decoration-current focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  onClick={onShowFailure}
                >
                  {status}
                </button>
              ) : (
                status
              )}
            </span>
          </div>
        </div>
        {row.aside}
      </div>
      {action ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="w-full min-w-[60px]"
          aria-label={named(action.spokenLabel ?? action.label)}
          aria-describedby={detail ? detailId : undefined}
          title={action.title}
          disabled={action.disabled}
          data-attention-row-action=""
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      ) : null}
    </div>
  )
}
