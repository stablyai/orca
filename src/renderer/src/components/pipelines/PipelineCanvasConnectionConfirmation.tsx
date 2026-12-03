import { useEffect, useId, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { CanvasConnectionEdit } from './pipeline-canvas-edits'

export function PipelineCanvasConnectionConfirmation({
  source,
  target,
  current,
  redirectMessage,
  edits,
  onApply,
  onCancel
}: {
  source: string
  target: string
  current?: string
  redirectMessage?: string
  edits: readonly CanvasConnectionEdit[]
  onApply: (edit: CanvasConnectionEdit) => void
  onCancel: () => void
}) {
  const t = useTranslate()
  const descriptionId = useId()
  const primary = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    primary.current?.focus()
  }, [edits])
  const labels = {
    accepted: t('pipelines.canvas.addAcceptedRoute', 'Add accepted transition'),
    conditional: t('pipelines.canvas.addConditionalRoute', 'Add conditional accepted transition'),
    failed: t('pipelines.canvas.addFailureRoute', 'Add proved-failure transition'),
    redirect: t('pipelines.canvas.redirectAcceptedRoute', 'Redirect accepted transition')
  }

  return (
    <div
      role="group"
      aria-label={t('pipelines.canvas.confirmConnection', 'Confirm transition')}
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card p-3 text-card-foreground"
    >
      <div id={descriptionId} className="min-w-0 flex-1 basis-56 space-y-1 break-words">
        <p className="text-sm font-medium">
          {t('pipelines.canvas.connectionPair', '{{source}} → {{target}}', { source, target })}
        </p>
        {current && (
          <p className="text-xs text-muted-foreground">
            {t(
              'pipelines.canvas.currentAcceptedTarget',
              'Current accepted destination · {{target}}',
              {
                target: current
              }
            )}
          </p>
        )}
        {redirectMessage && (
          <p className="text-xs text-destructive">
            {t('pipelines.canvas.redirectUnavailable', 'Redirect unavailable · {{reason}}', {
              reason: redirectMessage
            })}
          </p>
        )}
        {edits.some(({ outcome }) => outcome === 'conditional') && (
          <p className="text-xs text-muted-foreground">
            {t(
              'pipelines.canvas.conditionalRouteHelp',
              'For a conditional transition, set the output key and condition in the inspector.'
            )}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {edits.map((edit, index) => (
          <Button
            key={edit.outcome}
            ref={index === 0 ? primary : undefined}
            type="button"
            size="xs"
            variant={index === 0 ? 'default' : 'outline'}
            className="h-auto min-h-6 max-w-full whitespace-normal text-left"
            aria-describedby={descriptionId}
            onClick={() => onApply(edit)}
          >
            {labels[edit.outcome]}
          </Button>
        ))}
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          {t('common.cancel', 'Cancel')}
        </Button>
      </div>
    </div>
  )
}
